import { describe, expect, it } from "vitest";
import { runWelcomeFlow, type FlowDeps, type FlowMessage, type FlowOverlay } from "../src/main/welcomeFlow";

function harness(opts: { grab?: "ok" | "none" | "slow"; neverReady?: boolean; settle?: "settled" | "timeout" | "late"; enabled?: boolean; capture?: boolean } = {}) {
  let clock = 0;
  const timers: Array<{ at: number; fn: () => void; dead: boolean }> = [];
  const events: string[] = [];
  let handler: (m: FlowMessage) => void = () => undefined;
  let closedHandler: () => void = () => undefined;
  let settleResolve: (v: "settled" | "timeout") => void = () => undefined;
  let initMsg: FlowMessage | undefined;
  const overlay: FlowOverlay = {
    load: async () => {
      events.push("load");
    },
    showOffscreen: () => events.push("showOffscreen"),
    placePicture: async () => {
      events.push("placePicture");
      return true;
    },
    putOnScreen: () => events.push("putOnScreen"),
    send: (m) => {
      events.push(`send:${m.type}`);
      if (m.type === "init") initMsg = m;
    },
    onMessage: (h) => {
      handler = h;
      if (!opts.neverReady) setTimeout(() => h({ type: "ready" }), 0);
    },
    onClosed: (h) => {
      closedHandler = h;
    },
    removePicture: async () => {
      events.push("removePicture");
    },
    passThrough: () => events.push("passThrough"),
    focus: () => events.push("overlayFocus"),
    close: () => {
      events.push("close");
      closedHandler();
    },
    probeAudio: () => events.push("audioProbe"),
  };
  const main = {
    ready: async () => true,
    rect: () => ({ x: 10, y: 20, width: 800, height: 600 }),
    waitSettled: (_max: number, onContent: () => void) => {
      events.push("waitSettled");
      if (opts.settle === "late") return new Promise<"settled" | "timeout">((r) => (settleResolve = r));
      onContent();
      return Promise.resolve(opts.settle === "timeout" ? ("timeout" as const) : ("settled" as const));
    },
    showInPlace: () => events.push("showInPlace"),
    capture: async () => {
      events.push("capture");
      return opts.capture === false ? undefined : "data:image/png;base64,BBBB";
    },
    focus: () => events.push("mainFocus"),
  };
  const deps: FlowDeps = {
    enabled: async () => opts.enabled !== false,
    captureEnabled: async () => true,
    grab: async () => {
      if (opts.grab === "none") return undefined;
      if (opts.grab === "slow") return new Promise(() => undefined);
      events.push("grab");
      return { dataUrl: "data:image/bmp;base64,AAAA", dispW: 1536, dispH: 864 };
    },
    displaySize: () => ({ dispW: 1536, dispH: 864 }),
    makeOverlay: () => overlay,
    main,
    log: () => undefined,
    now: () => clock,
    after: (ms, fn) => {
      const t = { at: clock + ms, fn, dead: false };
      timers.push(t);
      return () => {
        t.dead = true;
      };
    },
  };
  const advance = async (ms: number) => {
    const end = clock + ms;
    for (;;) {
      for (let k = 0; k < 6; k += 1) await new Promise((r) => setTimeout(r, 0));
      const next = timers.filter((t) => !t.dead && t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      clock = Math.max(clock, next.at);
      next.dead = true;
      next.fn();
    }
    clock = end;
    await new Promise((r) => setTimeout(r, 0));
  };
  return { deps, events, advance, send: (m: FlowMessage) => handler(m), settle: () => settleResolve("settled"), init: () => initMsg };
}

describe("welcome flow (v178: app first, clip second)", () => {
  it("normal run: nothing visible until the app is ready; grab with the real window hidden; picture, then real window, then capture, then clip", async () => {
    const h = harness();
    const done = runWelcomeFlow(h.deps);
    await h.advance(1500);
    const i = (e: string) => h.events.indexOf(e);
    expect(i("waitSettled")).toBeGreaterThanOrEqual(0);
    expect(i("grab")).toBeGreaterThan(i("waitSettled"));
    expect(i("placePicture")).toBeGreaterThan(i("grab"));
    expect(i("putOnScreen")).toBeGreaterThan(i("placePicture"));
    expect(i("showInPlace")).toBeGreaterThan(i("putOnScreen"));
    expect(i("capture")).toBeGreaterThan(i("showInPlace"));
    expect(i("send:init")).toBeGreaterThan(i("capture"));
    const init = h.init() as { standin?: { app?: string; rect?: unknown } };
    expect(init.standin?.app).toBe("data:image/png;base64,BBBB");
    expect(init.standin?.rect).toBeTruthy();
    h.send({ type: "shown" });
    await h.advance(1600);
    expect(h.events).toContain("removePicture");
    expect(h.events).toContain("send:app");
    await h.advance(3500);
    expect(h.events).toContain("passThrough");
    h.send({ type: "done" });
    expect(await done).toBe("played");
    expect(h.events).toContain("close");
  });
  it("the clip never starts before the app is ready: no grab, no picture, no overlay on screen while waiting", async () => {
    const h = harness({ settle: "late" });
    const done = runWelcomeFlow(h.deps);
    await h.advance(20000);
    expect(h.events).not.toContain("grab");
    expect(h.events).not.toContain("putOnScreen");
    expect(h.events).not.toContain("showInPlace");
    expect(h.events).not.toContain("send:init");
    h.settle();
    await h.advance(1500);
    expect(h.events).toContain("send:init");
    h.send({ type: "failed", reason: "x" });
    expect(await done).toBe("failed");
  });
  it("app not ready in time: no clip, real window shown as it is", async () => {
    const h = harness({ settle: "timeout" });
    expect(await runWelcomeFlow(h.deps)).toBe("app-late");
    expect(h.events).not.toContain("send:init");
    expect(h.events).not.toContain("putOnScreen");
    expect(h.events).toContain("showInPlace");
    expect(h.events).toContain("close");
  });
  it("skip: the live window is already under the clip, keys go through", async () => {
    const h = harness();
    const done = runWelcomeFlow(h.deps);
    await h.advance(1500);
    h.send({ type: "shown" });
    await h.advance(1000);
    h.send({ type: "skip" });
    expect(h.events).toContain("passThrough");
    h.send({ type: "done" });
    expect(await done).toBe("skipped");
  });
  it("no screen picture: the clip still starts (own backdrop), nothing is placed", async () => {
    const h = harness({ grab: "none" });
    const done = runWelcomeFlow(h.deps);
    await h.advance(1500);
    expect(h.events).not.toContain("placePicture");
    expect(h.events).toContain("send:init");
    h.send({ type: "failed", reason: "x" });
    expect(await done).toBe("failed");
    expect(h.events).toContain("showInPlace");
  });
  it("slow grab does not block", async () => {
    const h = harness({ grab: "slow" });
    const done = runWelcomeFlow(h.deps);
    await h.advance(5000);
    expect(h.events).toContain("send:init");
    h.send({ type: "failed", reason: "x" });
    await done;
  });
  it("no picture of the real window: the clip still starts, without it", async () => {
    const h = harness({ capture: false });
    const done = runWelcomeFlow(h.deps);
    await h.advance(1500);
    expect((h.init() as { standin?: { app?: string } }).standin?.app).toBeUndefined();
    h.send({ type: "failed", reason: "x" });
    await done;
  });
  it("clip page never ready: real window shown, no clip", async () => {
    const h = harness({ neverReady: true });
    const done = runWelcomeFlow(h.deps);
    await h.advance(14000);
    expect(await done).toBe("failed");
    expect(h.events).not.toContain("send:init");
    expect(h.events).toContain("showInPlace");
  });
  it("clip never draws: failed after 6 s, real window shown", async () => {
    const h = harness();
    const done = runWelcomeFlow(h.deps);
    await h.advance(1500);
    await h.advance(6100);
    expect(await done).toBe("failed");
  });
  it("hard deadline: overlay closed 9 s after the first frames", async () => {
    const h = harness();
    const done = runWelcomeFlow(h.deps);
    await h.advance(1500);
    h.send({ type: "shown" });
    await h.advance(9100);
    expect(await done).toBe("timeout");
  });
  it("welcome off: real window shown, nothing else", async () => {
    const h = harness({ enabled: false });
    expect(await runWelcomeFlow(h.deps)).toBe("off");
    expect(h.events).toEqual(["showInPlace"]);
  });
});
