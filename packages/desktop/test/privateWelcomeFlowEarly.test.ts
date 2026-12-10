import { describe, expect, it } from "vitest";
import { runWelcomeFlowEarly } from "../src/main/welcomeFlowEarly";
import { type FlowDeps, type FlowMessage, type FlowOverlay } from "../src/main/welcomeFlow";

function harness(opts: { saved?: boolean; contentOnly?: boolean; grab?: "ok" | "none" | "slow"; neverReady?: boolean; settle?: "settled" | "timeout" | "late"; enabled?: boolean; capture?: boolean } = {}) {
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
      if (opts.contentOnly) {
        onContent();
        return new Promise<"settled" | "timeout">((r) => (settleResolve = r));
      }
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
    loadStandin: async () => (opts.saved ? "data:image/png;base64,SAVED" : undefined),
    saveStandin: async () => {
      events.push("saveStandin");
    },
  };
  const deps: any = {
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

describe("welcome flow v179 (clip is the loading screen)", () => {
  it("clip starts when the content appears, before the app is settled; real window stays hidden until clip second 3.8", async () => {
    const h = harness({ contentOnly: true, saved: true });
    const done = runWelcomeFlowEarly(h.deps);
    await h.advance(3000);
    const i = (e: string) => h.events.indexOf(e);
    expect(i("grab")).toBeGreaterThan(-1);
    expect(i("putOnScreen")).toBeGreaterThan(i("grab"));
    expect(i("send:init")).toBeGreaterThan(i("putOnScreen"));
    expect(h.events).not.toContain("showInPlace");
    expect(h.events).not.toContain("capture");
    expect((h.init() as { standin?: { app?: string } }).standin?.app).toBe("data:image/png;base64,SAVED");
    h.send({ type: "shown" });
    await h.advance(2000);
    h.settle();
    await h.advance(1000);
    expect(h.events).not.toContain("showInPlace");
    expect(h.events).not.toContain("send:app");
    await h.advance(1000);
    expect(h.events).toContain("showInPlace");
    expect(h.events).not.toContain("send:app");
    await h.advance(600);
    expect(h.events).toContain("send:app");
    await h.advance(2000);
    expect(h.events).toContain("passThrough");
    h.send({ type: "done" });
    expect(await done).toBe("played");
    await h.advance(2000);
    expect(h.events).toContain("saveStandin");
  });
  it("first run: no saved picture, clip gets only the rect", async () => {
    const h = harness({ contentOnly: true });
    const done = runWelcomeFlowEarly(h.deps);
    await h.advance(3000);
    const init = h.init() as { standin?: { app?: string; rect?: unknown } };
    expect(init.standin?.app).toBeUndefined();
    expect(init.standin?.rect).toBeTruthy();
    h.send({ type: "failed", reason: "x" });
    expect(await done).toBe("failed");
  });
  it("app already settled at content time: window still waits for clip second 3.8", async () => {
    const h = harness();
    const done = runWelcomeFlowEarly(h.deps);
    await h.advance(3000);
    h.send({ type: "shown" });
    await h.advance(3000);
    expect(h.events).not.toContain("showInPlace");
    await h.advance(1500);
    expect(h.events).toContain("showInPlace");
    await h.advance(600);
    expect(h.events).toContain("send:app");
    h.send({ type: "done" });
    expect(await done).toBe("played");
  });
  it("app late (after the clip's 7.2 s): clip is not told early, then told when settled", async () => {
    const h = harness({ contentOnly: true });
    const done = runWelcomeFlowEarly(h.deps);
    await h.advance(3000);
    h.send({ type: "shown" });
    await h.advance(12000);
    expect(h.events).not.toContain("send:app");
    h.settle();
    await h.advance(1000);
    expect(h.events).toContain("showInPlace");
    expect(h.events).toContain("send:app");
    h.send({ type: "done" });
    expect(await done).toBe("played");
  });
  it("skip shows the real window and passes input through", async () => {
    const h = harness({ contentOnly: true });
    const done = runWelcomeFlowEarly(h.deps);
    await h.advance(3000);
    h.send({ type: "shown" });
    await h.advance(500);
    h.send({ type: "skip" });
    expect(h.events).toContain("showInPlace");
    expect(h.events).toContain("passThrough");
    h.send({ type: "done" });
    expect(await done).toBe("skipped");
  });
  it("no content in time: no clip, window shown", async () => {
    const h = harness({ settle: "late" });
    const done = runWelcomeFlowEarly({ ...h.deps, timing: { contentWaitMs: 5000 } });
    await h.advance(6000);
    expect(await done).toBe("app-late");
    expect(h.events).not.toContain("send:init");
    expect(h.events).toContain("showInPlace");
  });
  it("off in settings", async () => {
    const h = harness({ enabled: false });
    expect(await runWelcomeFlowEarly(h.deps)).toBe("off");
    expect(h.events).toContain("showInPlace");
  });
});

describe("welcome flow v182 (stretch)", () => {
  it("sends the build-up length with init and delays the window show by it", async () => {
    const h = harness({ contentOnly: true });
    const done = runWelcomeFlowEarly({ ...h.deps, prefix: () => 8, timing: { showAtMs: 11800, passThroughMs: 12900, overlayLoadMs: 0 } });
    await h.advance(3000);
    expect((h.init() as { prefix?: number }).prefix).toBe(8);
    h.send({ type: "shown" });
    h.settle();
    await h.advance(9000);
    expect(h.events).not.toContain("showInPlace");
    await h.advance(3000);
    expect(h.events).toContain("showInPlace");
    await h.advance(700);
    expect(h.events).toContain("send:app");
    h.send({ type: "done" });
    expect(await done).toBe("played");
  });
});
