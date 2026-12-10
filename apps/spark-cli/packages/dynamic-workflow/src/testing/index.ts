/**
 * `@spark/dynamic-workflow/testing`: shared test assets for JournalStorePort implementers.
 * Executed only in the consumer test process (vitest is a devDependency of this package, never a runtime dependency).
 */

export { runJournalStoreContract } from "./journal-contract.js";
