export interface RegressionOptions {
  providersFile: string;
  listFile: string;
  outputDir?: string;
  dryRun?: boolean;
  signal?: AbortSignal;
  /** Test-injected transport; does not change the global fetch, and production defaults to the existing Adapter network path. */
  transport?: typeof globalThis.fetch;
  onProgress?: (message: string) => void;
}
export interface RegressionRow {
  providerId: string;
  modelId: string;
  caseId: string;
  reasoningLevel: string;
  repetition: number;
  status:
    | "pending"
    | "running"
    | "passed"
    | "failed"
    | "skipped"
    | "untested"
    | "cancelled"
    | "review";
  startedAt?: string | null;
  endedAt?: string | null;
  maxOutputTokens?: number;
  executionPath?: "session" | "websearch-handler" | "adapter-probe";
  requestCount?: number;
  detail: string;
  reasoningTokens: number | null;
  reasoningCharacters: number | null;
  firstTextMs: number | null;
  durationMs: number | null;
  finishReason: string | null;
  answer: string;
  requestParameters: Record<string, unknown>[];
  parameterCheck: "matched" | "mismatch" | "unobserved";
}
export interface RegressionReport {
  /** Default fields are only for reading old reports; new runs always write version and execution metadata. */
  schemaVersion?: 1;
  runId?: string;
  status?: "running" | "completed" | "cancelled" | "error";
  updatedAt?: string;
  endedAt?: string | null;
  execution?: {
    concurrency: { providers: number; models: number; cases: number };
    targets: {
      providerId: string;
      modelIds: string[];
      concurrency: { models: number; cases: number };
    }[];
  };
  startedAt: string;
  configHash: string;
  listHash: string;
  revision: number;
  dryRun: boolean;
  reasoningTask: { id: string; prompt: string; maxOutputTokens: number | null; timeoutMs: number };
  rows: RegressionRow[];
}
/** One round of three-level parallel regression driven by explicit config; always saves a redacted snapshot, and outputDir names the parent directory of each round's subdirectory. */
export interface ProviderRegressionContract {
  run(options: RegressionOptions): Promise<RegressionReport>;
}
