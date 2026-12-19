import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { canPrefetchRoboDog, scheduleRoboDogPrefetch } from '../lib/campus/robo-dog-load.ts';
import { compactRoboDogMeshes, createRoboDogGaitRig } from '../lib/campus/robo-dog-gait.ts';

test('慢网、省流和低内存设备不使用自动预取', () => {
  assert.equal(canPrefetchRoboDog({ effectiveType: '4g', saveData: false, deviceMemory: 8 }), true);
  assert.equal(canPrefetchRoboDog({}), true);
  assert.equal(canPrefetchRoboDog({ effectiveType: '3g' }), false);
  assert.equal(canPrefetchRoboDog({ effectiveType: 'slow-2g' }), false);
  assert.equal(canPrefetchRoboDog({ saveData: true }), false);
  assert.equal(canPrefetchRoboDog({ deviceMemory: 2 }), false);
});

test('取消空闲预取后不会再请求模型', async () => {
  let called = false;
  const cancel = scheduleRoboDogPrefetch(() => { called = true; }, { delayMs: 15, idleTimeoutMs: 10 });
  cancel();
  await new Promise(resolve => setTimeout(resolve, 45));
  assert.equal(called, false);
});

test('命名关节可独立驱动步态，两只狗不共享相位', () => {
  const visual = createRig();
  const otherVisual = createRig();
  const one = createRoboDogGaitRig(visual);
  const other = createRoboDogGaitRig(otherVisual);
  one.update(0.5, 'walking');
  assert.ok(Math.abs(visual.getObjectByName('roboDogHip0').rotation.x) > 0.01);
  assert.ok(Math.abs(visual.getObjectByName('roboDogKnee0').rotation.x) > 0.001);
  other.update(0.5, 'walking');
  other.update(3, 'idle');
  one.update(0.5, 'walking');
  assert.notEqual(visual.getObjectByName('roboDogHip0').rotation.x, otherVisual.getObjectByName('roboDogHip0').rotation.x);
});

test('同一刚体、同一材质的网格会合并为一次绘制', () => {
  const visual = createRig();
  const shell = new THREE.MeshStandardMaterial({ color: '#808080' });
  const accent = new THREE.MeshStandardMaterial({ color: '#cc0000' });
  visual.add(new THREE.Mesh(new THREE.BoxGeometry(), shell), new THREE.Mesh(new THREE.BoxGeometry(), accent));
  const hip = visual.getObjectByName('roboDogHip0');
  hip.add(new THREE.Mesh(new THREE.BoxGeometry(), shell), new THREE.Mesh(new THREE.BoxGeometry(), shell));
  compactRoboDogMeshes(visual);
  assert.equal(visual.children.filter(child => child instanceof THREE.Mesh).length, 2);
  const merged = hip.children.filter(child => child instanceof THREE.Mesh);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].geometry.getAttribute('position').count, 48);
});

function createRig() {
  const visual = new THREE.Group();
  visual.position.y = 0.25;
  for (let i = 0; i < 4; i++) {
    const hip = new THREE.Group();
    hip.name = `roboDogHip${i}`;
    const knee = new THREE.Group();
    knee.name = `roboDogKnee${i}`;
    hip.add(knee);
    visual.add(hip);
  }
  return visual;
}
