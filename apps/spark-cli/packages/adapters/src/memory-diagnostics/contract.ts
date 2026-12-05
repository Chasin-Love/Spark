export interface CliMemoryDiagnostics {
  /** Idempotently stops sampling; does not wait for the disk write and does not change the task lifecycle.*/
  stop(): void;
}
