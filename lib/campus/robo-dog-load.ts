export type RoboDogLoadStatus = 'idle' | 'scheduled' | 'loading' | 'preparing' | 'ready' | 'error';
export type RoboDogLoadPhase = 'downloading' | 'preparing';

export type RoboDogLoadOptions = {
  signal?: AbortSignal;
  onProgress?: (fraction: number | null) => void;
  onPhase?: (phase: RoboDogLoadPhase) => void;
};

export type RoboDogNetworkProfile = {
  saveData?: boolean;
  effectiveType?: string;
  deviceMemory?: number;
};

/** 只在网络和设备适合空闲下载时自动预取；慢网、省流或低内存设备由用户主动打开后加载。 */
export function canPrefetchRoboDog(profile: RoboDogNetworkProfile): boolean {
  if (profile.saveData) return false;
  if (profile.effectiveType && profile.effectiveType !== '4g') return false;
  return !(profile.deviceMemory !== undefined && profile.deviceMemory <= 2);
}

export function readRoboDogNetworkProfile(): RoboDogNetworkProfile {
  if (typeof navigator === 'undefined') return {};
  const current = navigator as Navigator & {
    connection?: { saveData?: boolean; effectiveType?: string };
    deviceMemory?: number;
  };
  return {
    saveData: current.connection?.saveData,
    effectiveType: current.connection?.effectiveType,
    deviceMemory: current.deviceMemory,
  };
}

/**
 * 校园首帧完成后延迟预取：先留 1.2 秒给首屏绘制和交互，再在浏览器空闲时执行。
 * 返回的取消函数同时清除定时器和尚未触发的空闲回调。
 */
export function scheduleRoboDogPrefetch(task: () => void, { delayMs = 1200, idleTimeoutMs = 2000 } = {}): () => void {
  let cancelled = false;
  let idleId: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    timer = null;
    if (cancelled) return;
    const requestIdle = (globalThis as typeof globalThis & {
      requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
    }).requestIdleCallback;
    if (requestIdle) {
      idleId = requestIdle(() => {
        idleId = null;
        if (!cancelled) task();
      }, { timeout: idleTimeoutMs });
    } else task();
  }, delayMs);
  return () => {
    cancelled = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (idleId !== null) {
      (globalThis as typeof globalThis & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback?.(idleId);
      idleId = null;
    }
  };
}
