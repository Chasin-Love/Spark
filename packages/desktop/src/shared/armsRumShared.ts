import {
  mapSparkEnvToArmsRumEnv,
  type SparkRuntimeEnv,
  SPARK_ARMS_RUM_ENDPOINT,
  SPARK_VERSION,
} from "@spark/shared";

/** The main-process init's browserCollectors, injected via autoInject into the renderer's RumSDK.init(collectors) */
export const ARMS_BROWSER_COLLECTORS = {
  perf: true,
  webvitals: true,
  exception: true,
  whiteScreen: true,
  api: true,
  staticResource: true,
  // click collection of user behavior is on; desktop interaction is dense, and report volume and noise rise - watch ARMS usage
  click: true,
  longTask: true,
} as const;

/** ARMS page-name resolution: one rule for file:// and dev-server, shared by the main process's parseViewName and the renderer */
export function parseArmsViewName(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "file:") {
      const fileName = parsed.pathname.split("/").pop() ?? "index.html";
      return fileName.replace(/\.html$/i, "") || "index";
    }
    const path = parsed.pathname || "/";
    return path.length > 120 ? `${path.slice(0, 120)}…` : path;
  } catch {
    return url.length > 120 ? `${url.slice(0, 120)}…` : url;
  }
}

/** Renderer Browser SDK init config (aligned with the main process's endpoint/env/version) */
export function buildArmsBrowserInitConfig(runtimeEnv: SparkRuntimeEnv) {
  return {
    enable: SPARK_ARMS_RUM_ENDPOINT !== "",
    version: SPARK_VERSION,
    endpoint: SPARK_ARMS_RUM_ENDPOINT,
    env: mapSparkEnvToArmsRumEnv(runtimeEnv),
    sessionConfig: {
      sampleRate: 1,
    },
    spaMode: false as const,
    parseViewName: parseArmsViewName,
    collectors: { ...ARMS_BROWSER_COLLECTORS },
  };
}
