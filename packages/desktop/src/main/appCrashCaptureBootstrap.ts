import { logger } from "./logger.js";
import { SPARK_ARMS_RUM_ENDPOINT } from "@spark/shared";
import { initializeCrashCapture, type CrashCapturePaths } from "./desktopCrashCapture.js";

// Must complete before appARMSBootstrap: desktopEarlyDataBaseDirBootstrap injects dataBaseDir first, then crashDumps is configured.
// remoteCrashReporterEnabled=true means ARMS has taken over remote crash reporting, so the local-only crashReporter is not started.
export const crashCapturePaths: CrashCapturePaths = initializeCrashCapture(
  logger,
  // Spark: remote crash reporting only exists when the user opted in to telemetry (endpoint set).
  // Otherwise the local-only crash reporter runs and nothing is uploaded.
  SPARK_ARMS_RUM_ENDPOINT !== "",
);
