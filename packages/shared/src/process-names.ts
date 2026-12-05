const SPARK_PROCESS_PREFIX = "spark";
const MAX_PROCESS_NAME_SEGMENT_LENGTH = 24;

function sanitizeProcessNameSegment(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }

  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!normalized) {
    return null;
  }

  return normalized.slice(0, MAX_PROCESS_NAME_SEGMENT_LENGTH);
}

function joinSparkProcessName(...segments: Array<string | null | undefined>): string {
  const sanitizedSegments = segments
    .map((segment) => sanitizeProcessNameSegment(segment))
    .filter((segment): segment is string => Boolean(segment));
  return [SPARK_PROCESS_PREFIX, ...sanitizedSegments].join("-");
}

function pickWorkspaceTag(workspacePath: string | null | undefined): string | undefined {
  const trimmedPath = workspacePath?.trim();
  if (!trimmedPath) {
    return undefined;
  }

  const parts = trimmedPath.split(/[\\/]+/).filter(Boolean);
  return parts.at(-1) ?? trimmedPath;
}

export function formatSparkMainProcessName(): string {
  return joinSparkProcessName("main");
}

export function formatSparkGpuProcessName(): string {
  return joinSparkProcessName("gpu");
}

export function formatSparkHostProcessName(label?: string): string {
  return joinSparkProcessName("host", label);
}

export function formatSparkRendererProcessName(windowTitle?: string): string {
  const normalizedTitle = windowTitle?.trim();
  if (!normalizedTitle || normalizedTitle === "Spark") {
    return joinSparkProcessName("renderer", "main");
  }

  if (normalizedTitle === "Resource Manager") {
    return joinSparkProcessName("renderer", "resource-manager");
  }

  const remoteWindowPrefix = "Spark - ";
  if (normalizedTitle.startsWith(remoteWindowPrefix)) {
    return joinSparkProcessName(
      "renderer",
      "remote",
      normalizedTitle.slice(remoteWindowPrefix.length),
    );
  }

  return joinSparkProcessName("renderer", normalizedTitle);
}

export function formatSparkAgentProcessName(provider: string, workspacePath?: string): string {
  return joinSparkProcessName("agent", provider, pickWorkspaceTag(workspacePath));
}

export function formatSparkUtilityProcessName(name?: string, type = "utility"): string {
  return joinSparkProcessName(type, name);
}
