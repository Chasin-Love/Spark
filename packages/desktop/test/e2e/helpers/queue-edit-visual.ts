export interface QueueEditVisualSample {
  at: number;
  visible: boolean;
  sameNode: boolean;
  pending: boolean;
  locked: boolean;
  opacity: number | null;
  top: number | null;
  composerText: string;
}

declare global {
  interface Window {
    __queueEditVisualProbe?: {
      finish(): Promise<QueueEditVisualSample[]>;
    };
  }
}

/**
 * Sample in the real page (docs/ui/chat-message-queue.md B09g); used for both Desktop execute and mobile web evaluate,
 * without modifying product state. Tracks the target row by queueItemId, recording the locking (pending) and local placeholder (locked) stages.
 */
export function startQueueEditVisualProbe(queueItemId: string): void {
  const queue = document.querySelector('[data-testid="v4-queue"]');
  if (!queue) throw new Error("单条队列视觉采样缺少队列");
  const pane = queue.closest("[data-session-id]");
  const samples: QueueEditVisualSample[] = [];
  let started = false;
  let stopped = false;
  let frame = 0;
  const sample = () => {
    if (!started || stopped) return;
    const current = pane?.querySelector('[data-testid="v4-queue"]');
    const row = current?.querySelector<HTMLElement>(`[data-queue-item-id="${queueItemId}"]`);
    const value: QueueEditVisualSample = {
      at: performance.now(),
      visible: Boolean(current),
      sameNode: current === queue,
      pending: row?.dataset.editPending === "true",
      locked: row?.dataset.editLocked === "true",
      opacity: row ? Number(getComputedStyle(row).opacity) : null,
      top: current?.getBoundingClientRect().top ?? null,
      composerText: pane?.querySelector('[data-testid="v4-composer-input"]')?.textContent ?? "",
    };
    // Only state changes are stored, keeping React commits shorter than a frame, avoiding pure polling missing the rollback between ACK and projection.
    const previous = samples.at(-1);
    if (
      !previous ||
      Object.keys(value).some(
        (key) =>
          key !== "at" &&
          value[key as keyof QueueEditVisualSample] !==
            previous[key as keyof QueueEditVisualSample],
      )
    )
      samples.push(value);
  };
  const tick = () => {
    sample();
    if (!stopped) frame = requestAnimationFrame(tick);
  };
  const click = (event: Event) => {
    const target = event.target instanceof Element ? event.target.closest("button") : null;
    if (started || target?.dataset.testid !== `v4-queue-item-edit-${queueItemId}`) return;
    started = true;
    sample();
    frame = requestAnimationFrame(tick);
  };
  const observer = new MutationObserver(sample);
  observer.observe(pane ?? document.body, { subtree: true, childList: true, attributes: true });
  document.addEventListener("click", click, true);
  window.__queueEditVisualProbe = {
    async finish() {
      // Wait for the settled state to really paint; no fixed sleep masking intermediate frames.
      await new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      );
      sample();
      stopped = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("click", click, true);
      delete window.__queueEditVisualProbe;
      return samples;
    },
  };
}

export function finishQueueEditVisualProbe(): Promise<QueueEditVisualSample[]> {
  if (!window.__queueEditVisualProbe) throw new Error("缺少队列视觉采样");
  return window.__queueEditVisualProbe.finish();
}

/**
 * The no-flicker assertions for frozen editing (docs/ui/chat-message-queue.md):
 * 1. The queue panel stays visible and unremounted throughout, and the target row is not removed;
 * 2. Between locking and local placeholder it never returns to an ordinary row (neither pending nor locked would brighten again and show action buttons);
 * 3. Once the placeholder appears it does not roll back;
 * 4. The composer body switches only once (original draft -> loaded content), never back to the original draft;
 * 5. The queue position changes at most once for the composer load, never jumping again afterwards.
 */
export function expectQueueFreezeEditWithoutFlash(
  samples: QueueEditVisualSample[],
  expected: { initialComposerText: string; loadedText: string },
): void {
  expect(samples.length).toBeGreaterThan(1);
  for (const sample of samples) {
    expect(sample.visible).toBe(true);
    expect(sample.sameNode).toBe(true);
    expect(sample.opacity).not.toBeNull();
  }
  const engagedAt = samples.findIndex((sample) => sample.pending || sample.locked);
  const lockedAt = samples.findIndex((sample) => sample.locked);
  expect(engagedAt).toBeGreaterThan(0);
  expect(lockedAt).toBeGreaterThanOrEqual(engagedAt);
  // Fix reason: the lock ACK may come earlier than the editLock projection; if it returned to an ordinary row in between, the user would see one brightness and button flicker.
  for (const sample of samples.slice(engagedAt)) {
    expect(sample.pending || sample.locked).toBe(true);
  }
  expect(samples.slice(lockedAt).every((sample) => sample.locked)).toBe(true);
  const normalize = (text: string) => text.replace(/\s+/gu, "");
  const loaded = normalize(expected.loadedText);
  const initial = normalize(expected.initialComposerText);
  const loadedAt = samples.findIndex((sample) => normalize(sample.composerText) === loaded);
  expect(loadedAt).toBeGreaterThanOrEqual(0);
  for (const sample of samples.slice(0, loadedAt)) {
    expect(normalize(sample.composerText)).toBe(initial);
  }
  for (const sample of samples.slice(loadedAt)) {
    expect(normalize(sample.composerText)).toBe(loaded);
  }
  const tops = samples.map((sample) => Math.round(sample.top!));
  const topChanges = tops.filter(
    (top, index) => index > 0 && Math.abs(top - tops[index - 1]!) >= 1,
  );
  expect(topChanges.length).toBeLessThanOrEqual(1);
}
