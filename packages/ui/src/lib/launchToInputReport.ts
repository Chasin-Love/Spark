import type { LaunchMarks } from "@spark/shared";

export function shouldReportLaunchToInput(state: {
  isStartupRenderBlocked: boolean;
  welcomeScreenOpen: boolean;
  alreadyReported: boolean;
}): boolean {
  // Gate cleared = RootStartupLoading has left and the composer is mounted; on welcome the gate is cleared but the login page shows with no composer, which does not count as "can type".
  return !state.alreadyReported && !state.isStartupRenderBlocked && !state.welcomeScreenOpen;
}

export function readRendererLaunchTimings(): {
  marks: LaunchMarks | null;
  rendererStart: number;
  reactCommit: number;
} | null {
  const w = window as Window & {
    __SPARK_LAUNCH_MARKS__?: LaunchMarks | null;
    __SPARK_RENDERER_START__?: number;
    __SPARK_REACT_COMMIT_AT__?: number;
  };
  const rendererStart = w.__SPARK_RENDERER_START__;
  const reactCommit = w.__SPARK_REACT_COMMIT_AT__;
  if (typeof rendererStart !== "number" || typeof reactCommit !== "number") {
    return null;
  }
  return { marks: w.__SPARK_LAUNCH_MARKS__ ?? null, rendererStart, reactCommit };
}
