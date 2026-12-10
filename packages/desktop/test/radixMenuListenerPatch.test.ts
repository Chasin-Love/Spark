import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// ZCT-2114201711710621696 regression guard: the once-listener patch for @radix-ui/react-menu's keyboard detection must exist.
//
// Chromium does not deduplicate repeated registration of once listeners (same callback same capture still adds an entry, deviating from the DOM spec;
// spec-conforming implementations like jsdom deduplicate, so the behavior difference cannot be reproduced in jsdom unit tests). radix menu's handleKeyDown
// re-attaches a pair of pointerdown/pointermove once listeners on every keypress; in Chromium/Electron they accumulate
// linearly with keypress count and have no stable cleanup path - a keyboard-heavy session (terminal) can accumulate hundreds of thousands of listeners in a day, blowing up renderer memory
// and triggering ANR. The patch removes the previous round's unconsumed old listeners before attaching a new pair, keeping at most one pair per menu instance.
//
// This test asserts the patched artifact contains the idempotent removal logic, preventing the patch from silently disappearing after dependency reinstall or version drift
// (pnpm patchedDependencies mismatched with the version errors out, but after a same-version reinstall this test is the last line of defense).

const menuDist = join(process.cwd(), "node_modules", "@radix-ui", "react-menu", "dist");

function readDist(fileName: string): string {
  return readFileSync(join(menuDist, fileName), "utf8");
}

function assertIdempotentRebind(bundle: string, source: string): void {
  const down = source.indexOf('document.addEventListener("pointerdown", handlePointer');
  const move = source.indexOf('document.addEventListener("pointermove", handlePointer');
  expect(down, `${bundle}: pointerdown once 监听注册必须存在`).toBeGreaterThan(-1);
  expect(move, `${bundle}: pointermove once 监听注册必须存在`).toBeGreaterThan(-1);

  // Core of the patch: every add must first remove the same handler, guaranteeing no accumulation with keypresses under Chromium semantics.
  const removeDown = source.lastIndexOf(
    'document.removeEventListener("pointerdown", handlePointer',
    down,
  );
  const removeMove = source.lastIndexOf(
    'document.removeEventListener("pointermove", handlePointer',
    move,
  );
  expect(
    removeDown,
    `${bundle}: 挂 pointerdown once 前必须先移除上一轮未消费的监听（ZCT-2114201711710621696）`,
  ).toBeGreaterThan(-1);
  expect(
    removeMove,
    `${bundle}: 挂 pointermove once 前必须先移除上一轮未消费的监听（ZCT-2114201711710621696）`,
  ).toBeGreaterThan(-1);
  expect(removeDown, `${bundle}: pointerdown 的移除必须紧邻其注册`).toBeGreaterThan(down - 400);
  expect(removeMove, `${bundle}: pointermove 的移除必须紧邻其注册`).toBeGreaterThan(move - 400);
}

describe("radix react-menu listener patch", () => {
  it("index.mjs 在挂 once 监听前幂等移除旧监听", () => {
    assertIdempotentRebind("index.mjs", readDist("index.mjs"));
  });

  it("index.js（CJS）在挂 once 监听前幂等移除旧监听", () => {
    assertIdempotentRebind("index.js", readDist("index.js"));
  });
});
