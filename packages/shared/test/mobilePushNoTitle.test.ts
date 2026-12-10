import { describe, expect, it } from "vitest";
import { collectMobilePushEvents } from "../src/web-remote-relay/domain/notification";

describe("mobile push events carry no conversation title (#34)", () => {
  it("omits session_title even when the session has a title", () => {
    const previous = { sessionId: "s1", title: "Secret plan", phase: "running", lastActivityAt: 1000 };
    const next = {
      sessionId: "s1",
      title: "Secret plan for the merger",
      phase: "running",
      lastActivityAt: 2000,
      pendingInteraction: { interactionId: "i1", kind: "permission" as const },
    };
    const events = collectMobilePushEvents("w1", previous, next);
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expect("session_title" in event && event.session_title !== undefined).toBe(false);
      expect(JSON.stringify(event)).not.toContain("Secret plan");
    }
  });
});
