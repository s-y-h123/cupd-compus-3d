import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildPatrolRoute } from '../lib/campus/robo-dog-patrol.ts';
import { createRoboDogFleet } from '../lib/campus/robo-dog-fleet.ts';
import { DOG_TRAFFIC } from '../lib/campus/robo-dog-traffic.ts';

// 节点测试不渲染画面；为信标和轨迹纹理提供最小的 Canvas/Window。
const gradient = { addColorStop() {} };
const context = { fillStyle: '', strokeStyle: '', lineWidth: 0, createRadialGradient: () => gradient,
  fillRect() {}, beginPath() {}, arc() {}, stroke() {}, fill() {} };
globalThis.window = { innerWidth: 1280, innerHeight: 720, addEventListener() {}, removeEventListener() {} };
globalThis.document = { ['create' + 'Element']: () => ({ width: 0, height: 0, getContext: () => context }) };

const roads = [{ from: 'A', to: 'B', points: [[0, 0], [40, 0]] }];
const forward = buildPatrolRoute({ id: 'forward', name: 'Forward', nameEn: 'Forward', checkpoints: ['A', 'B'], stopSeconds: 0 }, roads);
const reverse = buildPatrolRoute({ id: 'reverse', name: 'Reverse', nameEn: 'Reverse', checkpoints: ['B', 'A'], stopSeconds: 0 }, roads);

function createFleet() {
  let blockBays = false;
  const routes = new Map([[forward.id, forward], [reverse.id, reverse]]);
  const base = new THREE.Group(), road = new THREE.Group(), primary = new THREE.Group();
  primary.position.set(1000, 0, 1000);
  const template = new THREE.Group();
  for (let i = 0; i < 4; i++) {
    const hip = new THREE.Group(); hip.name = `roboDogHip${i}`;
    const knee = new THREE.Group(); knee.name = `roboDogKnee${i}`;
    hip.add(knee); template.add(hip);
  }
  const fleet = createRoboDogFleet({ baseGroup: base, roadGroup: road, routes, primary,
    speed: () => 1.2, collides: () => false, nearRoad: () => !blockBays, peopleNear: () => false });
  fleet.setTemplate(template);
  const id2 = fleet.add(), id3 = fleet.add();
  assert.equal(id2, 2);
  assert.equal(id3, 3);
  assert.equal(fleet.start(id2, 'forward'), true);
  assert.equal(fleet.start(id3, 'reverse'), true);
  return { fleet, base, setBlocked: (value) => { blockBays = value; } };
}

const camera = { position: new THREE.Vector3(0, 20, 100), fov: 45 };

test('两只机器狗在同一条路上对向相遇：低优先级靠边等待，来车通过后返回并全部完成', () => {
  const { fleet, base } = createFleet();
  let minimum = Infinity, yielding = 0, blocked = 0;
  for (let frame = 0; frame < 1800; frame++) {
    fleet.update(.1, camera, frame * 100);
    const first = base.getObjectByName('roboDog2'), second = base.getObjectByName('roboDog3');
    minimum = Math.min(minimum, Math.hypot(first.position.x - second.position.x, first.position.z - second.position.z));
    const states = fleet.states();
    yielding += states.filter(state => state.status === 'yielding').length;
    blocked += states.filter(state => state.status === 'blocked').length;
    if (states.every(state => state.status === 'completed')) break;
  }
  const states = fleet.states();
  assert.deepEqual(states.map(state => state.status), ['completed', 'completed']);
  assert.deepEqual(states.map(state => Math.round(state.distance)), [40, 40]);
  assert.equal(blocked, 0, '有可通行错车位时不应报告受阻');
  assert.ok(yielding > 0, '过程中应出现靠边礼让状态');
  assert.ok(minimum >= DOG_TRAFFIC.gap, `错车时两车中心距 ${minimum.toFixed(2)}m 小于安全间距`);
  assert.ok(minimum < 2.5, '应在靠边约 2.2m 后通过，而不是绕很远或瞬移');
});

test('找不到任何错车位时等待计时后明确报告路径受阻，不无限保持礼让', () => {
  const { fleet, setBlocked } = createFleet();
  setBlocked(true);
  for (let frame = 0; frame < 900; frame++) fleet.update(.1, camera, frame * 100);
  const states = fleet.states();
  assert.equal(states.find(state => state.id === 3).status, 'blocked');
  assert.notEqual(states.find(state => state.id === 2).status, 'blocked');
  assert.ok(states.every(state => state.distance < 40));
});
