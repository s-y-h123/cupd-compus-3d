import * as THREE from 'three';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { createRoboDogBeacon, createRoboDogPaint } from './robo-dog-appearance.ts';
import { createRoboDogGaitRig } from './robo-dog-gait.ts';
import { clonePatrolRoute, findPatrolDetour, refreshPatrolRouteLength, type PatrolRoute, type PatrolSnapshot, type PatrolStatus } from './robo-dog-patrol.ts';
import { DOG_TRAFFIC, findYieldBay, shouldYieldToDog, type TrafficDog, type YieldBay } from './robo-dog-traffic.ts';

/** 巡检轨迹只在实际走过的路面盖章；InstancedMesh 避免逐点创建网格。 */
export function createRoboDogTrail(roadGroup: THREE.Group, color: string) {
  const geometry = new THREE.PlaneGeometry(.9, 1.3);
  geometry.rotateX(-Math.PI / 2);
  const material = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: .88, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2 });
  const mesh = new THREE.InstancedMesh(geometry, material, 1800);
  mesh.name = 'roboDogVisitedRoad';
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  roadGroup.add(mesh);
  const lineGeometry = new LineGeometry();
  lineGeometry.setPositions([0, .16, 0, 0, .16, 0]);
  const lineMaterial = new LineMaterial({ color, linewidth: 4, transparent: true, opacity: .92, depthTest: true, depthWrite: false });
  const resize = () => lineMaterial.resolution.set(window.innerWidth, window.innerHeight);
  resize();
  window.addEventListener('resize', resize);
  const line = new Line2(lineGeometry, lineMaterial);
  line.name = 'roboDogVisitedRoute';
  line.visible = false;
  line.renderOrder = 6;
  roadGroup.add(line);
  const dummy = new THREE.Object3D();
  let lastX = 0, lastZ = 0, carry = 0;
  let linePoints: number[] = [];
  const stamp = (x: number, z: number, dx: number, dz: number) => {
    if (mesh.count >= mesh.instanceMatrix.count) return;
    dummy.position.set(x, .11, z);
    dummy.rotation.set(0, Math.atan2(dx, -dz), 0);
    dummy.updateMatrix();
    mesh.setMatrixAt(mesh.count++, dummy.matrix);
    mesh.instanceMatrix.needsUpdate = true;
    linePoints.push(x, .16, z);
    if (linePoints.length >= 6) {
      lineGeometry.setPositions(linePoints);
      line.visible = true;
    }
  };
  return {
    reset(x: number, z: number) { mesh.count = 0; line.visible = false; linePoints = [x, .16, z]; lastX = x; lastZ = z; carry = 0; },
    mark(x: number, z: number) {
      const dx = x - lastX, dz = z - lastZ;
      const length = Math.hypot(dx, dz);
      if (length < 1e-5) return;
      const ux = dx / length, uz = dz / length;
      for (let at = 1.5 - carry; at <= length; at += 1.5)
        stamp(lastX + ux * at, lastZ + uz * at, ux, uz);
      carry = (carry + length) % 1.5;
      lastX = x; lastZ = z;
    },
    setColor(hex: string) { material.color.set(hex); lineMaterial.color.set(hex); },
    dispose() { window.removeEventListener('resize', resize); roadGroup.remove(mesh, line); geometry.dispose(); material.dispose(); lineGeometry.dispose(); lineMaterial.dispose(); },
  };
}

type FleetDog = {
  id: number;
  root: THREE.Group;
  route: PatrolRoute | null;
  status: PatrolStatus;
  leg: number;
  point: number;
  distance: number;
  stopTime: number;
  detours: number;
  trail: ReturnType<typeof createRoboDogTrail>;
  beacon: ReturnType<typeof createRoboDogBeacon>;
  gait: (dt: number, motion: 'idle' | 'walking' | 'turning') => void;
  materials: Set<THREE.Material>;
  traffic: (YieldBay & { phase: 'leaving' | 'waiting' | 'returning' }) | null;
  deadlockTime: number;
};

export function createRoboDogFleet({ baseGroup, roadGroup, routes, primary, speed, collides, nearRoad, peopleNear, primaryActive = () => true }: {
  baseGroup: THREE.Group;
  roadGroup: THREE.Group;
  routes: Map<string, PatrolRoute>;
  primary: THREE.Group;
  speed: () => number;
  collides: (x: number, z: number) => boolean;
  nearRoad: (x: number, z: number) => boolean;
  peopleNear: (x: number, z: number, radius: number) => boolean;
  primaryActive?: () => boolean;
}) {
  const dogs = new Map<number, FleetDog>();
  const colors = ['#1975c6', '#ed8a19', '#2a9c70'];
  let template: THREE.Object3D | null = null;
  let nextId = 2;
  const tooClose = (x: number, z: number, exclude?: number) => {
    if (Math.hypot(primary.position.x - x, primary.position.z - z) < 1.7) return true;
    for (const dog of dogs.values())
      if (dog.id !== exclude && Math.hypot(dog.root.position.x - x, dog.root.position.z - z) < 1.7) return true;
    return false;
  };
  const snapshot = (dog: FleetDog): PatrolSnapshot => ({
    routeId: dog.route?.id ?? null,
    status: dog.status,
    checkpoint: dog.route?.checkpoints[Math.min(dog.leg + 1, dog.route.checkpoints.length - 1)] ?? null,
    checkpointIndex: dog.route ? Math.min(dog.leg + 1, dog.route.checkpoints.length - 1) : 0,
    checkpointCount: dog.route?.checkpoints.length ?? 0,
    distance: dog.distance,
    total: dog.route?.length ?? 0,
    detours: dog.detours,
  });
  const poseOf = (id: number, root: THREE.Object3D): TrafficDog => {
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(root.quaternion);
    return { id, x: root.position.x, z: root.position.z, forwardX: forward.x, forwardZ: forward.z };
  };
  const dogActive = (dog: FleetDog) => Boolean(dog.route) && !['idle', 'paused', 'blocked', 'completed'].includes(dog.status);
  const otherDogs = (dog: FleetDog) => [
    { pose: poseOf(1, primary), active: primaryActive() },
    ...[...dogs.values()].filter(other => other.id !== dog.id)
      .map(other => ({ pose: poseOf(other.id, other.root), active: dogActive(other) })),
  ];
  const higherPriorityNear = (dog: FleetDog, point: YieldBay['anchor'], radius: number) =>
    otherDogs(dog).some(({ pose, active }) => active && pose.id < dog.id && Math.hypot(pose.x - point[0], pose.z - point[1]) < radius);

  /** 低优先级机器狗发现来车后立即靠边；找不到安全站位则计时，超时明确报告受阻。 */
  const startTrafficManeuver = (dog: FleetDog, dt: number): boolean => {
    const self = poseOf(dog.id, dog.root);
    const others = otherDogs(dog);
    const conflict = others.some(({ pose, active }) => active && shouldYieldToDog(self, pose));
    if (!conflict) {
      dog.deadlockTime = 0;
      return false;
    }
    const bay = findYieldBay(self, others.map(other => other.pose), (x, z) => !collides(x, z) && nearRoad(x, z));
    if (bay) {
      dog.traffic = { ...bay, phase: 'leaving' };
      dog.deadlockTime = 0;
      dog.status = 'yielding';
      return true;
    }
    dog.deadlockTime += dt;
    if (dog.deadlockTime >= DOG_TRAFFIC.deadlockSeconds) {
      dog.status = 'blocked';
      dog.deadlockTime = 0;
    } else dog.status = 'yielding';
    return false;
  };

  /** 驶入站位、等待来车通过、返回原巡检中心线；其间不推进巡检里程和轨迹。 */
  const advanceTrafficManeuver = (dog: FleetDog, dt: number): 'idle' | 'walking' | 'turning' => {
    const maneuver = dog.traffic;
    if (!maneuver) return 'idle';
    if (maneuver.phase === 'waiting') {
      dog.status = 'yielding';
      if (higherPriorityNear(dog, maneuver.anchor, DOG_TRAFFIC.releaseDistance)) return 'idle';
      maneuver.phase = 'returning';
    } else if (maneuver.phase === 'returning' && higherPriorityNear(dog, maneuver.anchor, DOG_TRAFFIC.releaseDistance)) {
      maneuver.phase = 'leaving';
    }
    const target = maneuver.phase === 'returning' ? maneuver.anchor : maneuver.target;
    const dx = target[0] - dog.root.position.x, dz = target[1] - dog.root.position.z;
    const distance = Math.hypot(dx, dz);
    if (distance < .04) {
      dog.root.position.set(target[0], 0, target[1]);
      if (maneuver.phase === 'leaving') {
        maneuver.phase = 'waiting';
        return 'idle';
      }
      dog.traffic = null;
      dog.deadlockTime = 0;
      dog.status = 'turning';
      return 'idle';
    }
    const direction = new THREE.Vector3(dx / distance, 0, dz / distance);
    const heading = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, -1), direction);
    const angle = dog.root.quaternion.angleTo(heading);
    dog.status = 'yielding';
    if (angle > .055) {
      dog.root.quaternion.slerp(heading, Math.min(1, 1.8 * dt / angle));
      return 'turning';
    }
    const step = Math.min(distance, Math.max(.6, Math.min(2, speed())) * 1.35 * dt);
    dog.root.position.set(dog.root.position.x + direction.x * step, 0, dog.root.position.z + direction.z * step);
    dog.root.quaternion.copy(heading);
    return 'walking';
  };
  return {
    setTemplate(visual: THREE.Object3D) { template = visual; },
    positions() { return [...dogs.values()].map(dog => dog.root.position); },
    tooClose,
    add() {
      if (!template || dogs.size >= 3) return null;
      const id = nextId;
      const color = colors[(id - 2) % colors.length];
      const ordered = [...routes.values()];
      const point = [...ordered.slice((id - 2) % ordered.length), ...ordered.slice(0, (id - 2) % ordered.length)]
        .flatMap(route => route.legs[0].points)
        .find(([x, z]) => !collides(x, z) && !tooClose(x, z) && !peopleNear(x, z, 1.45));
      if (!point) return null;
      nextId++;
      const visual = template.clone(true);
      const materials = new Set<THREE.Material>();
      visual.traverse(object => {
        if (object instanceof THREE.Mesh) {
          object.material = Array.isArray(object.material)
            ? object.material.map(material => material.clone()) : object.material.clone();
          for (const material of Array.isArray(object.material) ? object.material : [object.material]) materials.add(material);
        }
      });
      createRoboDogPaint(visual)(color);
      visual.traverse(object => {
        if (object instanceof THREE.Mesh)
          for (const material of Array.isArray(object.material) ? object.material : [object.material]) materials.add(material);
      });
      const root = new THREE.Group();
      root.name = `roboDog${id}`;
      root.add(visual);
      root.position.set(point[0], 0, point[1]);
      baseGroup.add(root);
      const beacon = createRoboDogBeacon(root, color);
      const trail = createRoboDogTrail(roadGroup, color);
      dogs.set(id, { id, root, route: null, status: 'idle', leg: 0, point: 1, distance: 0, stopTime: 0, detours: 0, trail, beacon, gait: createRoboDogGaitRig(visual).update, materials, traffic: null, deadlockTime: 0 });
      return id;
    },
    remove(id: number) {
      const dog = dogs.get(id);
      if (!dog) return;
      dog.beacon.dispose(); dog.trail.dispose(); baseGroup.remove(dog.root);
      dog.materials.forEach(material => material.dispose());
      dogs.delete(id);
    },
    start(id: number, routeId: string) {
      const dog = dogs.get(id), route = routes.get(routeId);
      if (!dog || !route) return false;
      const first = route.legs[0].points;
      const index = first.findIndex(([x, z], i) => i < first.length - 1 && !collides(x, z) && !peopleNear(x, z, 1.8) && !tooClose(x, z, id));
      if (index < 0) return false;
      dog.route = clonePatrolRoute(route); dog.leg = 0; dog.point = 1;
      dog.route.legs[0].points = dog.route.legs[0].points.slice(index);
      refreshPatrolRouteLength(dog.route);
      dog.distance = 0;
      dog.stopTime = 0; dog.detours = 0; dog.status = 'turning';
      dog.traffic = null; dog.deadlockTime = 0;
      dog.root.position.set(first[index][0], 0, first[index][1]);
      dog.trail.reset(dog.root.position.x, dog.root.position.z);
      return true;
    },
    stop(id: number) {
      const dog = dogs.get(id);
      if (dog) { dog.route = null; dog.status = 'idle'; dog.traffic = null; dog.deadlockTime = 0; }
    },
    states() { return [...dogs.values()].map(dog => ({ id: dog.id, ...snapshot(dog) })); },
    update(dt: number, camera: THREE.Camera, time: number) {
      for (const dog of dogs.values()) {
        let motion: 'idle' | 'walking' | 'turning' = 'idle';
        if (dog.traffic) motion = advanceTrafficManeuver(dog, dt);
        else if (dog.route && (dog.status === 'walking' || dog.status === 'yielding') &&
          startTrafficManeuver(dog, dt)) {
          motion = advanceTrafficManeuver(dog, dt);
        } else if (dog.route && !['idle', 'paused', 'blocked', 'completed'].includes(dog.status)) {
          const route = dog.route;
          if (dog.status === 'checking') {
            dog.stopTime = Math.max(0, dog.stopTime - dt);
            if (!dog.stopTime) {
              if (dog.leg === route.legs.length - 1) dog.status = 'completed';
              else { dog.leg++; dog.point = 1; dog.status = 'turning'; }
            }
          } else {
            const leg = route.legs[dog.leg];
            while (dog.point < leg.points.length && Math.hypot(leg.points[dog.point][0] - dog.root.position.x, leg.points[dog.point][1] - dog.root.position.z) < .08) dog.point++;
            if (dog.point >= leg.points.length) {
              dog.distance = Math.min(route.length, route.legs.slice(0, dog.leg + 1).reduce((sum, part) => sum + part.length, 0));
              dog.stopTime = route.stopSeconds; dog.status = 'checking';
            } else {
              const [x, z] = leg.points[dog.point];
              const distance = Math.hypot(x - dog.root.position.x, z - dog.root.position.z);
              const direction = new THREE.Vector3((x - dog.root.position.x) / distance, 0, (z - dog.root.position.z) / distance);
              const heading = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, -1), direction);
              const angle = dog.root.quaternion.angleTo(heading);
              if (angle > .055) {
                dog.root.quaternion.slerp(heading, Math.min(1, 1.8 * dt / angle));
                dog.status = 'turning';
              } else {
                const step = Math.min(distance, speed() * dt);
                const nx = dog.root.position.x + direction.x * step, nz = dog.root.position.z + direction.z * step;
                if (collides(nx, nz)) {
                  const detour = dog.detours < 3 && findPatrolDetour(
                    [dog.root.position.x, dog.root.position.z], leg.points, dog.point,
                    (x, z) => !collides(x, z) && nearRoad(x, z));
                  if (detour) {
                    leg.points.splice(dog.point, detour.rejoinIndex - dog.point + 1, ...detour.waypoints);
                    refreshPatrolRouteLength(route);
                    dog.detours++;
                    dog.status = 'turning';
                  } else dog.status = 'blocked';
                }
                else if (peopleNear(nx, nz, 1.45) || tooClose(nx, nz, dog.id)) dog.status = 'yielding';
                else {
                  dog.root.position.set(nx, 0, nz);
                  dog.root.quaternion.copy(heading);
                  dog.trail.mark(nx, nz);
                  dog.distance = Math.min(route.length, dog.distance + step);
                  dog.status = 'walking';
                  dog.deadlockTime = 0;
                  if (distance - step < .08) dog.point++;
                }
              }
            }
          }
          motion = dog.status === 'walking' ? 'walking' : dog.status === 'turning' ? 'turning' : 'idle';
        }
        dog.gait(dt, motion);
        dog.beacon.update(camera, time, false);
      }
    },
  };
}
