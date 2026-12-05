import {
  collectVisibleSparkBackgroundTaskControlItems,
  getSparkBackgroundTaskControlItemElapsedMs,
  isActiveSparkBackgroundTaskControlItem,
  parseSparkBackgroundTaskControlItems,
  type SparkBackgroundTaskControlItem,
  type SparkBackgroundTaskControlStatus,
} from "./background-task-controls.js";

export type SparkBackgroundBashJobStatus = SparkBackgroundTaskControlStatus;
export type SparkBackgroundBashJob = SparkBackgroundTaskControlItem & {
  taskKind: "bash";
};

export function parseSparkBackgroundBashJobs(value: unknown): SparkBackgroundBashJob[] {
  return parseSparkBackgroundTaskControlItems(value).filter(isBackgroundBashJob);
}

export function isActiveSparkBackgroundBashJob(job: SparkBackgroundBashJob): boolean {
  return isActiveSparkBackgroundTaskControlItem(job);
}

export function getSparkBackgroundBashJobElapsedMs(
  job: SparkBackgroundBashJob,
  now = Date.now(),
): number {
  return getSparkBackgroundTaskControlItemElapsedMs(job, now);
}

export function collectVisibleSparkBackgroundBashJobs(
  jobs: readonly SparkBackgroundBashJob[],
  now = Date.now(),
  thresholdMs = 30_000,
): Array<SparkBackgroundBashJob & { elapsedMs: number }> {
  return collectVisibleSparkBackgroundTaskControlItems(jobs, now, thresholdMs) as Array<
    SparkBackgroundBashJob & { elapsedMs: number }
  >;
}

function isBackgroundBashJob(job: SparkBackgroundTaskControlItem): job is SparkBackgroundBashJob {
  return job.taskKind === "bash";
}
