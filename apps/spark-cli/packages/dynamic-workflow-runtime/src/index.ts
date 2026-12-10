/**
 * `@spark/dynamic-workflow-runtime`: the sandbox harness.
 *
 * Exposes the harness entry, the wire protocol types, entry-file rendering and persistence (`renderChildEntry` /
 * `writeChildEntryFile`, with which tests and tools mint entry files of the same shape as production), and the child-process exit `childMain`.
 * The SEA hidden subcommand (`__forge-dwf-child`) no longer imports this package: the entry file carries its own childMain, and the subcommand only
 * `import()`s the file and calls its `start`.
 */

export {
  runWorkflowScript,
  type DriverFactory,
  type RunControlBinding,
  type RunWorkflowOptions,
} from "./harness.js";
export {
  childMain,
  renderChildEntry,
  type ChildMainDeps,
  type ChildReadlineInterface,
  type ChildVmModule,
} from "./child-source.js";
export {
  childEntryFileName,
  fallbackWorkflowRunsDir,
  workflowRunsDir,
  writeChildEntryFile,
  type ChildEntryFile,
  type HarnessWarning,
  type WriteChildEntryFileInput,
} from "./child-entry-file.js";
export {
  type ChildMessage,
  type ChildPayload,
  type CompleteMessage,
  type CreateActorMessage,
  type EventMessage,
  type ParentMessage,
  type RequestMessage,
  type ResponseMessage,
  type WireError,
} from "./protocol.js";
