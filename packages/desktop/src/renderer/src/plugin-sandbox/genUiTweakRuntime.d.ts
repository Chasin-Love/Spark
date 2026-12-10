import type { GenUiTweakMessage, GenUiTweakResult } from "@spark/shared/gen-ui";

/** The type boundary is validated by the Gen UI message schema; function bodies keep the upstream JavaScript. */
export function installGenUiTweakRuntime(
  callTool: (
    name: "__zcode_visualization_annotations__",
    message: GenUiTweakMessage,
  ) => Promise<GenUiTweakResult>,
): void;
