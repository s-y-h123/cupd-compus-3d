export type TrafficPoint = [number, number];

export type TrafficDog = {
  id: number;
  x: number;
  z: number;
  forwardX: number;
  forwardZ: number;
};

export type YieldBay = {
  anchor: TrafficPoint;
  target: TrafficPoint;
  offset: number;
  side: 1 | -1;
};

export const DOG_TRAFFIC = {
  gap: 1.7,
  lookahead: 6,
  releaseDistance: 3,
  deadlockSeconds: 8,
  bayOffsets: [2.2, 3.0, 3.8, 4.6],
} as const;

/**
 * 对向或近似垂直交叉，且对方在自车前方接近时才需要主动让行。
 * 同向跟车由安全间距控制，不触发靠边，避免前车为本应跟随的后车让路。
 */
export function hasPriorityConflict(self: TrafficDog, other: TrafficDog): boolean {
  const dx = other.x - self.x, dz = other.z - self.z;
  const distance = Math.hypot(dx, dz);
  if (distance < 1e-3 || distance > DOG_TRAFFIC.lookahead) return false;
  if (dx * self.forwardX + dz * self.forwardZ <= .1) return false;
  const headingDot = self.forwardX * other.forwardX + self.forwardZ * other.forwardZ;
  return headingDot < .35;
}

/** 编号小者优先；只在冲突发生在自己前方时低优先级一方才需要靠边。 */
export function shouldYieldToDog(self: TrafficDog, other: TrafficDog): boolean {
  return other.id < self.id && hasPriorityConflict(self, other);
}

/** 在当前位置右侧优先寻找可用错车位；必须整段可通行，且不能停进其他狗的安全距离。 */
export function findYieldBay(self: TrafficDog, others: readonly TrafficDog[], allowed: (x: number, z: number) => boolean): YieldBay | null {
  const rightX = -self.forwardZ, rightZ = self.forwardX;
  for (const offset of DOG_TRAFFIC.bayOffsets) {
    for (const side of [1, -1] as const) {
      const target: TrafficPoint = [self.x + rightX * offset * side, self.z + rightZ * offset * side];
      let clear = true;
      for (let i = 1; i <= 4 && clear; i++) {
        const t = i / 4;
        const x = self.x + (target[0] - self.x) * t, z = self.z + (target[1] - self.z) * t;
        if (!allowed(x, z)) clear = false;
        else if (i < 4 && others.some(other => Math.hypot(other.x - x, other.z - z) < 1.1)) clear = false;
      }
      if (!clear) continue;
      if (!others.every(other => Math.hypot(other.x - target[0], other.z - target[1]) >= DOG_TRAFFIC.gap + .15)) continue;
      return { anchor: [self.x, self.z], target, offset, side };
    }
  }
  return null;
}
