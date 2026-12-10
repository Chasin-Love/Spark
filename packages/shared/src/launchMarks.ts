/** The four startup moments (epoch milliseconds) collected by the main process. The renderer computes the per-phase durations from them. */
export interface LaunchMarks {
  /** process.getCreationTime(): process creation (anchor T0) */
  createdAt: number;
  /** Date.now() at the top of the main/index.ts module (T1) */
  mainStart: number;
  /** Date.now() at the entry of the app.whenReady callback (T2) */
  appReady: number;
  /** Date.now() before loadURL inside the main window's loadWindow (T3) */
  loadUrl: number;
}

/** The parameter name carrying the launch marks in the main window loadURL query string */
export const LAUNCH_MARKS_QUERY_KEY = "forgeLaunchMarks";

export function serializeLaunchMarks(marks: LaunchMarks): string {
  return JSON.stringify(marks);
}

export function parseLaunchMarks(raw: string | null | undefined): LaunchMarks | null {
  if (raw == null || raw === "") {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (parsed == null || typeof parsed !== "object") {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  const keys: (keyof LaunchMarks)[] = ["createdAt", "mainStart", "appReady", "loadUrl"];
  const result = {} as LaunchMarks;
  for (const key of keys) {
    const value = record[key];
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return null;
    }
    result[key] = value;
  }
  return result;
}
