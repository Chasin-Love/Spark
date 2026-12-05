import { LocalTtftObserver } from "./contract.js";
import type { LocalTtftRecord } from "@spark/shared";

/** Desktop local observations do not enter the cloud egress by default. */
export function createLocalObserver(onRecord: (record: LocalTtftRecord) => void) {
  const observer = new LocalTtftObserver(onRecord);
  observer.enabled = true;
  observer.localOnly = true;
  return observer;
}
