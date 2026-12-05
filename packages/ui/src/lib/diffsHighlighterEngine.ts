import type { HighlighterTypes } from "@pierre/diffs";
import type { WorkerInitializationRenderOptions } from "@pierre/diffs/react";
import type { BundledTheme } from "shiki";

/**
 * @pierre/diffs by default uses shiki's JavaScript regex engine (shiki-js). That engine translates each TextMate
 * grammar into a giant RegExp and holds it forever in an engine-level cache, and V8 compiles executed regexes into native code in
 * code space; double-byte text (Chinese comments, etc.) gets compiled one more time. The main window and the 4 diff workers share one
 * 256MB code range, and after long running it fills up with these regexes, triggering the renderer's V8 OOM
 * (CALL_AND_RETRY_LAST, with old-space still largely free, the code cage "ran out of reservation").
 * The oniguruma WASM engine's regexes live in wasm linear memory, occupy no V8 code space, and are the reference implementation for TextMate grammars.
 */
export const DIFFS_PREFERRED_HIGHLIGHTER: HighlighterTypes = "shiki-wasm";

export interface DiffsHighlighterThemeSettings {
  lightTheme: BundledTheme;
  darkTheme: BundledTheme;
}

/** The diff worker pool's init parameters; the main-thread fallback rendering and the workers must use the same engine choice. */
export function createDiffsWorkerHighlighterOptions(
  settings: DiffsHighlighterThemeSettings,
): WorkerInitializationRenderOptions {
  return {
    theme: {
      light: settings.lightTheme,
      dark: settings.darkTheme,
    },
    // Per-word diff computation of different patches costs extra main-thread time; keep the library's default thresholds for now,
    // and tighten separately later based on slow logs, so one change does not introduce a "highlighting suddenly vanished" regression.
    lineDiffType: "word-alt",
    maxLineDiffLength: 1_000,
    tokenizeMaxLineLength: 1_000,
    useTokenTransformer: false,
    preferredHighlighter: DIFFS_PREFERRED_HIGHLIGHTER,
  };
}
