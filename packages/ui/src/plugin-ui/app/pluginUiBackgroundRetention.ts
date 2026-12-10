interface RetainedPage {
  visible: boolean;
  busy(): boolean;
  running(): boolean;
  suspend(): Promise<boolean>;
}

const BACKGROUND_LIMIT = 4;
const INACTIVE_MS = 30 * 60_000;

/** Manages only explicitly declared MCP pages; it does not take over shared capacity or the Gen UI five-minute reclamation. */
export class PluginUiBackgroundRetention<T extends RetainedPage> {
  private readonly pages = new Map<T, number>();
  private readonly pending = new Set<T>();
  private cancelTimer: (() => void) | undefined;
  private evaluating = false;
  private changedDuringEvaluation = false;
  private windowVisible = true;

  constructor(
    private readonly timer: (run: () => void, ms: number) => () => void,
    private readonly now: () => number = Date.now,
  ) {}

  register(page: T): void {
    if (!this.pages.has(page)) this.pages.set(page, this.now());
    this.changed();
  }
  release(page: T): void {
    this.pages.delete(page);
    this.pending.delete(page);
    this.changed();
  }
  activity(page: T): void {
    if (this.pages.has(page)) this.pages.set(page, this.now());
    this.changed();
  }
  setWindowVisible(visible: boolean): void {
    if (this.windowVisible === visible) return;
    // Idle time is not accumulated while visible; minimizing starts timing from the current moment.
    for (const page of this.pages.keys()) if (page.visible) this.pages.set(page, this.now());
    this.windowVisible = visible;
    this.changed();
  }
  canRecycle(page: T): boolean {
    const lastActive = this.pages.get(page);
    if (lastActive === undefined) return true;
    return (
      this.background().length > BACKGROUND_LIMIT &&
      !(this.windowVisible && page.visible) &&
      !page.busy() &&
      this.now() - lastActive >= INACTIVE_MS
    );
  }
  claim(page: T): boolean {
    if (!this.pages.has(page)) return true;
    if (this.pending.has(page) || !this.canRecycle(page)) return false;
    // The five-minute timer and busy/idle callbacks also request reclamation; the slot is reserved first and then the Agent is awaited, to avoid evicting down to below four pages at the same time.
    this.pending.add(page);
    return true;
  }
  finish(page: T): void {
    this.pending.delete(page);
  }
  changed(): void {
    this.cancelTimer?.();
    this.cancelTimer = undefined;
    if (this.evaluating) {
      this.changedDuringEvaluation = true;
      return;
    }
    this.evaluating = true;
    // Visibility/busy-idle changes of the same round are merged; the final state is read before reclamation, and page release is not re-entered inside event callbacks.
    void Promise.resolve().then(async () => {
      try {
        for (const [page] of this.background().sort((a, b) => a[1] - b[1])) {
          if (!this.pages.has(page) || !page.running() || !this.canRecycle(page)) continue;
          await page.suspend().catch(() => false);
        }
      } finally {
        this.evaluating = false;
        if (this.changedDuringEvaluation) {
          this.changedDuringEvaluation = false;
          this.changed();
        } else this.schedule();
      }
    });
  }
  private background(): [T, number][] {
    return [...this.pages].filter(
      ([page]) =>
        page.running() && !this.pending.has(page) && !(this.windowVisible && page.visible),
    );
  }
  private schedule(): void {
    const background = this.background();
    if (background.length <= BACKGROUND_LIMIT) return;
    const remaining = background
      .filter(([page]) => !page.busy())
      .map(([, lastActive]) => lastActive + INACTIVE_MS - this.now())
      .filter((ms) => ms > 0);
    // A candidate that is due but refused by the Agent waits for the next state event, and must not be retried with a zero-delay loop.
    if (remaining.length)
      this.cancelTimer = this.timer(() => this.changed(), Math.min(...remaining));
  }
}
