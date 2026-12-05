export interface E2ERunnerFinalizationGuard {
  arm(): void;
  disarm(): void;
  isArmed(): boolean;
}

export function createE2ERunnerFinalizationGuard(options: {
  onTimeout: () => void;
  timeoutMs: number;
}): E2ERunnerFinalizationGuard {
  let timer: ReturnType<typeof setTimeout> | null = null;

  return {
    arm() {
      if (timer) clearTimeout(timer);
      // Fix reason: after the last worker ends, without a ref handle Node may silently exit 0
      // before WDIO's onComplete continuation. Default ref semantics are deliberately kept here.
      timer = setTimeout(() => {
        timer = null;
        options.onTimeout();
      }, options.timeoutMs);
    },
    disarm() {
      if (timer) clearTimeout(timer);
      timer = null;
    },
    isArmed() {
      return timer !== null;
    },
  };
}
