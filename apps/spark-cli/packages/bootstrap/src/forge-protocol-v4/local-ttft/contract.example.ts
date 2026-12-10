import { LocalTtftRecorder } from "./contract.js";
import type { LocalTtftFacts } from "@spark/shared";

/** The checkpoint reuses the existing protocol exit; the actual first output is still confirmed by the content frame. */
export function createLocalRecorder(onCheckpoint: (facts: LocalTtftFacts) => void) {
  return new LocalTtftRecorder(undefined, undefined, onCheckpoint);
}
