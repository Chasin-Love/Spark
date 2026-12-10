import { describe, expect, it } from "vitest";
import {
  CAFE_EXTEND_MINUTES,
  cafeMinutesLeft,
  cafeModeState,
  extendCafeDeadline,
  startCafeDeadline,
} from "../src/cafe/cafeModeTimer.js";

const NOW = 1_800_000_000_000;
const MIN = 60_000;

describe("cafe mode timer", () => {
  it("is off by default", () => {
    expect(cafeModeState(NOW, undefined)).toBe("off");
    expect(cafeModeState(NOW, 0)).toBe("off");
    expect(startCafeDeadline(NOW, 0)).toBe(0);
    expect(startCafeDeadline(NOW, -5)).toBe(0);
    expect(startCafeDeadline(NOW, 1.5)).toBe(0);
  });
  it("goes active, warning (last 5 minutes), then expired", () => {
    const end = startCafeDeadline(NOW, 60);
    expect(end).toBe(NOW + 60 * MIN);
    expect(cafeModeState(NOW, end)).toBe("active");
    expect(cafeModeState(NOW + 54 * MIN, end)).toBe("active");
    expect(cafeModeState(NOW + 55 * MIN, end)).toBe("warning");
    expect(cafeModeState(NOW + 60 * MIN - 1, end)).toBe("warning");
    expect(cafeModeState(NOW + 60 * MIN, end)).toBe("expired");
  });
  it("extends by 30 minutes, from the end while running and from now when time is up", () => {
    expect(CAFE_EXTEND_MINUTES).toBe(30);
    const end = NOW + 3 * MIN;
    expect(extendCafeDeadline(NOW, end)).toBe(end + 30 * MIN);
    expect(extendCafeDeadline(NOW + 10 * MIN, end)).toBe(NOW + 40 * MIN);
    expect(extendCafeDeadline(NOW, 0)).toBe(NOW + 30 * MIN);
  });
  it("counts minutes left, rounded up", () => {
    expect(cafeMinutesLeft(NOW, NOW + 4 * MIN + 1)).toBe(5);
    expect(cafeMinutesLeft(NOW, NOW - 1)).toBe(0);
  });
});
