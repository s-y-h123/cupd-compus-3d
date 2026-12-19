import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';

export type DogMotion = 'idle' | 'walking' | 'turning';
export type DogGait = { update: (dt: number, motion: DogMotion) => void };

/** 源模型中每只腿的四组部件；优化脚本会把这些组名写入 GLB。 */
export const ROBO_DOG_LEG_PART_NAMES = [
  'roboDogLegShellParts',
  'roboDogLegThighParts',
  'roboDogLegShinParts',
  'roboDogLegFootParts',
] as const;

function gaitRig(visual: THREE.Object3D) {
  const hips = [0, 1, 2, 3].map(i => visual.getObjectByName(`roboDogHip${i}`));
  const knees = [0, 1, 2, 3].map(i => visual.getObjectByName(`roboDogKnee${i}`));
  return hips.every(Boolean) && knees.every(Boolean) ? { hips: hips as THREE.Group[], knees: knees as THREE.Group[] } : null;
}

/** 主狗、额外机器狗与模型预览共用的步态；只依赖命名关节，不依赖资产节点索引。 */
export function createRoboDogGaitRig(visual: THREE.Object3D): DogGait {
  const rig = gaitRig(visual);
  const idleHeight = visual.position.y;
  if (!rig) return { update() {} };
  let phase = 0, blend = 0;
  return {
    update(dt, motion) {
      const target = motion === 'walking' ? 1 : motion === 'turning' ? .55 : 0;
      blend += (target - blend) * Math.min(1, dt * 7);
      if (motion !== 'idle') phase += dt * (motion === 'turning' ? 5 : 8);
      for (let i = 0; i < 4; i++) {
        const wave = Math.sin(phase + (i === 0 || i === 3 ? 0 : Math.PI));
        rig.hips[i].rotation.x = wave * .27 * blend;
        rig.knees[i].rotation.x = Math.max(0, -wave) * .34 * blend;
      }
      visual.position.y = idleHeight + Math.abs(Math.sin(phase * 2)) * .012 * blend;
    },
  };
}

/**
 * 建立四个髋转轴和四个膝转轴。优化后的 GLB 以稳定名称标记四组腿部源部件，
 * 不再依赖被 prune 或重新导出会改变的节点索引。
 */
export async function createRoboDogGait(gltf: GLTF, visual: THREE.Object3D): Promise<DogGait> {
  if (gltf.animations.length) {
    const mixer = new THREE.AnimationMixer(gltf.scene);
    const action = mixer.clipAction(gltf.animations[0]);
    action.play();
    return { update(dt, motion) { action.paused = motion === 'idle'; mixer.update(dt); } };
  }
  const groups = ROBO_DOG_LEG_PART_NAMES.map(name => visual.getObjectByName(name));
  const root = groups[0]?.parent;
  if (!root || !groups.every(group => group?.parent === root && group.children.length === 4))
    return { update() {} };
  const pieces = groups.map(group => [...group!.children]);
  // 四组腿部节点均带 0.1 缩放；转轴挂在其父级时必须换算到父级坐标。
  const sourceScale = groups[0]!.scale.x;
  if (!Number.isFinite(sourceScale) || sourceScale <= 0 || !groups.every(group => Math.abs(group!.scale.x - sourceScale) < 1e-5))
    return { update() {} };

  const hips: THREE.Group[] = [], knees: THREE.Group[] = [];
  root.updateMatrixWorld(true);
  for (let i = 0; i < 4; i++) {
    const left = i % 2 === 0;
    const front = i >= 2;
    const sourceX = left ? -2 : 2;
    const sourceY = front ? -1 : 2.3;
    const kneeY = front ? -2.2 : 3.5;
    const hip = new THREE.Group();
    hip.name = `roboDogHip${i}`;
    hip.position.set(sourceX * sourceScale, sourceY * sourceScale, 5.2 * sourceScale);
    root.add(hip);
    hip.updateMatrixWorld(true);
    for (const set of pieces.slice(0, 2)) hip.attach(set[i]);
    const knee = new THREE.Group();
    knee.name = `roboDogKnee${i}`;
    knee.position.set(0, (kneeY - sourceY) * sourceScale, -2.5 * sourceScale);
    hip.add(knee);
    knee.updateMatrixWorld(true);
    for (const set of pieces.slice(2)) knee.attach(set[i]);
    hips.push(hip);
    knees.push(knee);
  }
  for (const group of groups) group!.removeFromParent();
  compactRoboDogMeshes(visual, hips, knees);
  return createRoboDogGaitRig(visual);
}

/**
 * 每个刚体转轴内按材质合并网格：206 次绘制降为约 23 次，同时保持八条腿的
 * 独立转轴和原有外壳材质，供换色逻辑继续识别。
 */
export function compactRoboDogMeshes(visual: THREE.Object3D, hips = gaitRig(visual)?.hips, knees = gaitRig(visual)?.knees): void {
  if (!hips || !knees) return;
  const pivots = [visual, ...hips, ...knees];
  const pivotSet = new Set(pivots);
  const buckets = new Map<THREE.Object3D, Map<THREE.Material, THREE.Mesh[]>>();
  visual.updateMatrixWorld(true);
  visual.traverse(object => {
    if (!(object instanceof THREE.Mesh) || Array.isArray(object.material)) return;
    let parent = object.parent;
    while (parent && !pivotSet.has(parent)) parent = parent.parent;
    if (!parent) return;
    let byMaterial = buckets.get(parent);
    if (!byMaterial) buckets.set(parent, byMaterial = new Map());
    const meshes = byMaterial.get(object.material);
    if (meshes) meshes.push(object);
    else byMaterial.set(object.material, [object]);
  });
  const used = new Set<THREE.BufferGeometry>();
  for (const [pivot, byMaterial] of buckets) {
    pivot.updateWorldMatrix(true, false);
    const inverse = pivot.matrixWorld.clone().invert();
    for (const [material, meshes] of byMaterial) {
      if (meshes.length < 2) continue;
      const geometries: THREE.BufferGeometry[] = [];
      for (const mesh of meshes) {
        mesh.updateWorldMatrix(true, false);
        const geometry = mesh.geometry.clone();
        geometry.applyMatrix4(inverse.clone().multiply(mesh.matrixWorld));
        geometries.push(geometry);
      }
      const merged = mergeGeometries(geometries, false);
      for (const geometry of geometries) geometry.dispose();
      if (!merged) continue;
      const combined = new THREE.Mesh(merged, material);
      combined.name = `roboDogMerged_${pivot === visual ? 'body' : pivot.name}_${material.name || material.uuid.slice(0, 8)}`;
      combined.castShadow = meshes.some(mesh => mesh.castShadow);
      combined.receiveShadow = meshes.some(mesh => mesh.receiveShadow);
      pivot.add(combined);
      for (const mesh of meshes) {
        used.add(mesh.geometry);
        mesh.removeFromParent();
      }
    }
  }
  for (const geometry of used) geometry.dispose();
}
