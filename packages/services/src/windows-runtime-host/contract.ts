import type { ChildProcessWithoutNullStreams } from "node:child_process";

export interface WindowsRuntimeHost {
  /** stdio belongs to the CLI; the pid/exit of ChildProcess belong to the native hosting program and cannot be taken as the CLI identity. */
  readonly child: ChildProcessWithoutNullStreams;
  /** The PID is unknown before the startup handshake completes, but the caller already owns child and close, so a starting process must not be missed in the records. */
  readonly runtimePid: number | undefined;
  ready(): Promise<number>;
  /** The CLI is allowed to start running only after the caller installs the protocol and lifecycle listeners; repeated calls share the result. */
  start(): Promise<void>;
  /** After EOF keep the native 1800ms wrap-up window; succeeds only when the Job is empty and the helper has exited. A failure can be waited on again. */
  close(deadlineAtMs: number): Promise<void>;
  /** Root exit and the whole Job tree emptying are different facts; this event reports only the root lifecycle. */
  onRootExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
}

export interface WindowsRuntimeHostSpawnOptions {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
}
