import { describe, expect, it, vi } from "vitest";
import { createMessageRelay, runWelcomeFx, type WelcomeFromWindow, type WelcomeToWindow, type WelcomeWindowLike } from "../src/main/privateWelcomeFx.js";

function fakeWindow() {
  const sent: WelcomeToWindow[] = [];
  let handler: (m: WelcomeFromWindow) => void = () => {};
  let closedHandler: () => void = () => {};
  const w = {
    sent,
    closed: 0,
    shown: 0,
    send: (m: WelcomeToWindow) => void sent.push(m),
    onMessage: (h: (m: WelcomeFromWindow) => void) => void (handler = h),
    onClosed: (h: () => void) => void (closedHandler = h),
    show() { this.shown++; },
    close() { this.closed++; },
    emit: (m: WelcomeFromWindow) => handler(m),
    emitClosed: () => closedHandler(),
  };
  return w satisfies WelcomeWindowLike & Record<string, unknown>;
}
const logger = () => ({ info: vi.fn(), warn: vi.fn() });
function base(over: Partial<Parameters<typeof runWelcomeFx>[0]> = {}) {
  const win = fakeWindow();
  const log = logger();
  const deps = {
    enabled: async () => true,
    captureEnabled: async () => true,
    captureDesktop: async () => ({ dataUrl: "data:image/jpeg;base64,AAA", dispW: 1920, dispH: 1080 }),
    displaySize: () => ({ dispW: 1366, dispH: 768 }),
    openWindow: async () => win,
    waitForApp: async () => ({ app: "data:image/png;base64,BBB", rect: { x: 10, y: 20, w: 800, h: 600 } }),
    logger: log,
    ...over,
  };
  return { win, log, deps };
}
const tick = () => new Promise((r) => setTimeout(r, 5));

describe("runWelcomeFx", () => {
  it("loads the window first, grabs the screen after (a stuck grab is cut by its limit), then sends init with the stand-in at once", async () => {
    const getStandIn = vi.fn(async () => ({ rect: { x: 1, y: 2, w: 3, h: 4 } }));
    const { win, deps } = base({ captureDesktop: () => new Promise<never>(() => {}), captureTimeoutMs: 30, getStandIn });
    const p = runWelcomeFx(deps);
    await new Promise((r) => setTimeout(r, 60));
    win.emit({ type: "ready" });
    await new Promise((r) => setTimeout(r, 40));
    expect(win.sent[0]).toMatchObject({ type: "init", desktop: undefined, standin: { rect: { x: 1, y: 2, w: 3, h: 4 } } });
    expect(win.sent[1]).toMatchObject({ type: "app" });
    win.emit({ type: "done" });
    expect(await p).toBe("played");
  });
  it("does nothing when the welcome switch is off", async () => {
    const open = vi.fn();
    const { deps } = base({ enabled: async () => false, openWindow: open });
    expect(await runWelcomeFx(deps)).toBe("off");
    expect(open).not.toHaveBeenCalled();
  });
  it("plays with a capture: init carries the picture, then the app picture arrives, done ends it", async () => {
    const { win, deps } = base();
    const p = runWelcomeFx(deps);
    await tick();
    win.emit({ type: "ready" });
    await tick();
    expect(win.sent[0]).toMatchObject({ type: "init", desktop: "data:image/jpeg;base64,AAA", dispW: 1920, dispH: 1080 });
    expect(win.sent[1]).toMatchObject({ type: "app", app: "data:image/png;base64,BBB" });
    expect(win.shown).toBe(1);
    win.emit({ type: "done" });
    expect(await p).toBe("played");
    expect(win.closed).toBe(1);
  });
  it("does not even call the capture when the capture switch is off (no screen picture taken)", async () => {
    const cap = vi.fn();
    const { win, deps, log } = base({ captureEnabled: async () => false, captureDesktop: cap });
    const p = runWelcomeFx(deps);
    await tick();
    win.emit({ type: "ready" });
    await tick();
    expect(cap).not.toHaveBeenCalled();
    expect(win.sent[0]).toMatchObject({ type: "init", desktop: undefined, dispW: 1366, dispH: 768 });
    expect(log.info.mock.calls.flat().join(" ")).toContain("no screen picture taken");
    win.emit({ type: "done" });
    expect(await p).toBe("played");
  });
  it("falls back to the generated backdrop when capture throws, returns nothing, or is too slow", async () => {
    for (const captureDesktop of [
      async () => { throw new Error("denied"); },
      async () => undefined,
      () => new Promise<never>(() => {}),
    ]) {
      const { win, deps } = base({ captureDesktop: captureDesktop as never, captureTimeoutMs: 20 });
      const p = runWelcomeFx(deps);
      await new Promise((r) => setTimeout(r, 60));
      win.emit({ type: "ready" });
      await new Promise((r) => setTimeout(r, 60)); // the picture is taken after "ready", and a slow one gives up after 20 ms
      expect(win.sent[0]).toMatchObject({ type: "init", desktop: undefined });
      win.emit({ type: "done" });
      expect(await p).toBe("played");
    }
  });
  it("never rejects when the window cannot open or reports a failure, and does not hang when it never gets ready", async () => {
    const a = base({ openWindow: async () => { throw new Error("no gpu"); } });
    expect(await runWelcomeFx(a.deps)).toBe("failed");
    const b = base();
    const pb = runWelcomeFx(b.deps);
    await tick();
    b.win.emit({ type: "failed", reason: "no webgl" });
    expect(await pb).toBe("failed");
    expect(b.win.closed).toBe(1);
    const c = base({ readyTimeoutMs: 20 });
    expect(await runWelcomeFx(c.deps)).toBe("failed");
  });
  it("reports skipped when the user skipped, and a hard time limit closes a stuck animation", async () => {
    const s = base();
    const ps = runWelcomeFx(s.deps);
    await tick();
    s.win.emit({ type: "ready" });
    s.win.emit({ type: "skip" });
    s.win.emit({ type: "done" });
    expect(await ps).toBe("skipped");
    const t = base({ maxTotalMs: 30 });
    const pt = runWelcomeFx(t.deps);
    await tick();
    t.win.emit({ type: "ready" });
    expect(await pt).toBe("timeout");
    expect(t.win.closed).toBe(1);
  });
  it("brings the real window forward after the animation ends, by done, by timeout, and even if that step throws", async () => {
    const afterEnd = vi.fn();
    const a = base({ afterEnd });
    const pa = runWelcomeFx(a.deps);
    await tick();
    a.win.emit({ type: "ready" });
    a.win.emit({ type: "done" });
    await pa;
    expect(afterEnd).toHaveBeenCalledTimes(1);
    const afterEnd2 = vi.fn();
    const b = base({ afterEnd: afterEnd2, maxTotalMs: 30 });
    const pb = runWelcomeFx(b.deps);
    await tick();
    b.win.emit({ type: "ready" });
    expect(await pb).toBe("timeout");
    expect(afterEnd2).toHaveBeenCalledTimes(1);
    const c = base({ afterEnd: () => { throw new Error("x"); } });
    const pc = runWelcomeFx(c.deps);
    await tick();
    c.win.emit({ type: "ready" });
    c.win.emit({ type: "done" });
    expect(await pc).toBe("played");
  });
  it("reveals the invisible overlay and the real window once the first frame is drawn, and still does so by timer if the page never says shown", async () => {
    const onShown = vi.fn();
    const a = base({ onShown });
    const reveal = vi.fn();
    (a.win as unknown as { reveal: () => void }).reveal = reveal;
    const pa = runWelcomeFx(a.deps);
    await tick();
    a.win.emit({ type: "ready" });
    a.win.emit({ type: "shown" });
    a.win.emit({ type: "shown" });
    expect(reveal).toHaveBeenCalledTimes(1);
    expect(onShown).toHaveBeenCalledTimes(1);
    a.win.emit({ type: "done" });
    await pa;
    // If the page never draws a frame, the overlay is closed (never revealed blank) and the normal app shows.
    const onShown2 = vi.fn();
    const afterEnd = vi.fn();
    const b = base({ onShown: onShown2, afterEnd, revealFallbackMs: 10 });
    const pb = runWelcomeFx(b.deps);
    await tick();
    b.win.emit({ type: "ready" });
    await new Promise((r) => setTimeout(r, 60));
    expect(onShown2).not.toHaveBeenCalled();
    expect(await pb).toBe("failed");
    expect(afterEnd).toHaveBeenCalledTimes(1);
    expect(b.win.closed).toBe(1);
  });
  it("sends the app message with no picture when the app capture fails", async () => {
    const { win, deps } = base({ waitForApp: async () => { throw new Error("x"); } });
    const p = runWelcomeFx(deps);
    await tick();
    win.emit({ type: "ready" });
    await tick();
    expect(win.sent[1]).toEqual({ type: "app" });
    win.emit({ type: "done" });
    await p;
  });
  it("ignores unknown messages", async () => {
    const { win, deps } = base();
    const p = runWelcomeFx(deps);
    await tick();
    win.emit({ type: "bogus" } as never);
    win.emit({ type: "ready" });
    await tick();
    win.emit({ type: "done" });
    expect(await p).toBe("played");
  });
});

describe("createMessageRelay", () => {
  it("hands messages that arrived before the first subscriber over, in order", () => {
    const relay = createMessageRelay<string>();
    relay.push("ready");
    relay.push("shown");
    const got: string[] = [];
    relay.subscribe((m) => got.push(m));
    relay.push("done");
    expect(got).toEqual(["ready", "shown", "done"]);
  });
  it("does not replay old messages to a later subscriber", () => {
    const relay = createMessageRelay<string>();
    relay.push("a");
    const one: string[] = [];
    const two: string[] = [];
    relay.subscribe((m) => one.push(m));
    relay.subscribe((m) => two.push(m));
    relay.push("b");
    expect(one).toEqual(["a", "b"]);
    expect(two).toEqual(["b"]);
  });
});

describe("runWelcomeFx repeated ready", () => {
  it("answers a repeated ready only once", async () => {
    const { win, deps } = base();
    const p = runWelcomeFx(deps);
    await tick();
    win.emit({ type: "ready" });
    win.emit({ type: "ready" });
    await tick();
    expect(win.sent.filter((m) => m.type === "init").length).toBe(1);
    expect(win.shown).toBe(1);
    win.emit({ type: "done" });
    await p;
  });
});

describe("runWelcomeFx real desktop first (v163)", () => {
  it("waits for the real screen picture (even a slow one) before showing the overlay, never the made-up backdrop", async () => {
    const order: string[] = [];
    const { win, deps } = base({
      captureDesktop: (async () => { order.push("grab-start"); await new Promise((r) => setTimeout(r, 150)); order.push("grab-done"); return { dataUrl: "data:image/png;base64,AA", dispW: 10, dispH: 10 }; }) as never,
    });
    const origShow = win.show.bind(win);
    win.show = () => { order.push("show"); origShow(); };
    const p = runWelcomeFx(deps);
    await new Promise((r) => setTimeout(r, 250));
    expect(order).toEqual(["grab-start", "grab-done"]); // nothing shown before the picture is in
    win.emit({ type: "ready" });
    await new Promise((r) => setTimeout(r, 50));
    expect(order).toEqual(["grab-start", "grab-done", "show"]);
    expect(win.sent[0]).toMatchObject({ type: "init", desktop: "data:image/png;base64,AA" });
    win.emit({ type: "done" });
    expect(await p).toBe("played");
  });
});
