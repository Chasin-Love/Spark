import type { CommandPayloadMap } from "@spark/shared/forge-protocol-v4";
import type { SendInputOptions } from "../app/types.js";

/** The original session record owns the count; a lease creates no second run state or scheduling lock. */
export interface SessionResidencyFinalizationOwner {
  residencyFinalizationCount?: number;
}
export type ModelExecutionInput = NonNullable<CommandPayloadMap["sendText"]["modelExecution"]>;
export type ModelExecutionContext = NonNullable<SendInputOptions["modelExecution"]>;

export interface SessionExecutionContract {
  /** After cancelling execution, wait for all in-flight wind-up of the original instance to exit; completion is never guessed from time. */
  waitForSessionResidencyFinalization(owner: SessionResidencyFinalizationOwner): Promise<void>;
  /** Copy and freeze this round request auth; credentials are never persisted. */
  createModelExecutionContext(input: ModelExecutionInput): ModelExecutionContext;
  /** Synchronously increase the original record count, returning an idempotent release function. */
  acquireSessionResidencyFinalization(owner: SessionResidencyFinalizationOwner): () => void;
  /** Hold first, then execute; released on success, failure or a synchronous throw, never swallowing errors. */
  runWithSessionResidencyFinalization<T>(
    owner: SessionResidencyFinalizationOwner,
    run: () => Promise<T>,
  ): Promise<T>;
}
