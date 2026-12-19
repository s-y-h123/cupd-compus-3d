import test from 'node:test';
import assert from 'node:assert/strict';
import { DOG_TRAFFIC, findYieldBay, hasPriorityConflict, shouldYieldToDog } from '../lib/campus/robo-dog-traffic.ts';

const dog = (id, x, z, forwardX, forwardZ) => ({ id, x, z, forwardX, forwardZ });

test('对向与交叉冲突只让低优先级一方靠边，同向跟车不主动让路', () => {
  const oncoming = dog(1, 4, 0, -1, 0);
  const self = dog(3, 0, 0, 1, 0);
  assert.equal(hasPriorityConflict(self, oncoming), true);
  assert.equal(shouldYieldToDog(self, oncoming), true);
  assert.equal(shouldYieldToDog(dog(2, 0, 0, 1, 0), dog(3, 4, 0, -1, 0)), false);
  assert.equal(hasPriorityConflict(self, dog(1, 4, 0, 1, 0)), false, '同向行驶不触发靠边');
  assert.equal(hasPriorityConflict(self, dog(1, -4, 0, -1, 0)), false, '只对自车前方的接近目标让行');
  assert.equal(hasPriorityConflict(self, dog(1, 0, -4, 0, 1)), false, '横向来车到身后时不持续让行');
  assert.equal(shouldYieldToDog(self, dog(1, 2, 2, 0, -1)), true, '约 90 度交叉且对方在前方时让行');
  assert.equal(hasPriorityConflict(self, dog(1, 8, 0, -1, 0)), false, '超出观察距离不提前靠边');
});

test('右侧优先寻找错车位，右侧被占或不可通行时改选左侧', () => {
  const self = dog(3, 0, 0, 1, 0);
  const right = findYieldBay(self, [], () => true);
  assert.ok(right);
  assert.equal(right.side, 1);
  assert.equal(right.offset, DOG_TRAFFIC.bayOffsets[0]);
  assert.deepEqual(right.anchor, [0, 0]);
  assert.ok(right.target[1] > 0, '沿前进方向的右手侧应位于 Z 正方向');

  const left = findYieldBay(self, [], (x, z) => z <= .5);
  assert.ok(left);
  assert.equal(left.side, -1);
  assert.ok(left.target[1] < 0);

  const occupied = findYieldBay(self, [dog(2, right.target[0], right.target[1], 1, 0)], () => true);
  assert.ok(occupied);
  assert.ok(Math.hypot(occupied.target[0], occupied.target[1] - DOG_TRAFFIC.bayOffsets[0]) >= DOG_TRAFFIC.gap + .15);
  assert.notDeepEqual(occupied.target, right.target);
  assert.equal(findYieldBay(self, [], () => false), null);
});
