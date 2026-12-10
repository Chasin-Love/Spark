import type { Event } from "@spark/rpc";
import { ServiceChannels } from "@spark/shared";
import type {
  ContributionMessage,
  ExecuteCommandInput,
  ExtensionEnv,
  ExtensionHostStatus,
  ExtensionLogEntry,
  ExtensionLogsSnapshot,
  ExtensionStaticTable,
  GetExtensionLogsInput,
  MentionItemsResult,
  ProvideMentionItemsInput,
  WorkbenchReport,
} from "@spark/shared/extension-host";
import { createServiceDescriptor } from "#src/descriptors.js";

/**
 * The slot data message the Renderer receives (section 16.1), with two owners' data in one stream:
 * - `static`: the static table (the owner is this service), whole; a new copy is pushed after the manifest is re-read.
 * - `snapshot` / `delta`: the contribution table (the owner is the extension process: run state and dynamic values).
 * - `detached`: there is currently no connected extension process (restarting or stopped). It is not a second contribution table, and only means 'no usable snapshot';
 *   the static table is unaffected.
 */
export type ExtensionsContributionsMessage =
  | ContributionMessage
  | { kind: "detached" }
  | { kind: "static"; table: ExtensionStaticTable };

/**
 * The Window Host's extension facade (docs/plugins/extension-host.md sections 3.5, 4). The Renderer accesses extensions only through it and
 * IExtensionViewsService (extension views, views/contract.ts).
 * Registered only on the desktop local Host: it does not enter the remote workspace RPC contract, source-settings or the phone whitelist.
 */
export interface IExtensionsService {
  /**
   * Subscribe to slot data: first receive the current static table (when the manifest has not finished reading rev is 0 and there are no plugins), then the current contribution table snapshot
   * (detached when there is none), and afterwards the re-read static table, deltas and later snapshots. The static table is re-read when the plugin manifest changes and on
   * 'reload extensions'; when the extension process stops the static table continues as usual.
   */
  onDynamicContributions(input?: undefined): Event<ExtensionsContributionsMessage>;
  /** Subscribe to the extension process state (the owner is Main's supervisor): first receive the current state, then changes. */
  onDynamicHostStatus(input?: undefined): Event<ExtensionHostStatus>;
  /** Execute an extension command (for example clicking a composer.status entry). The scope is checked by the Window Host. */
  executeCommand(input: ExecuteCommandInput): Promise<void>;
  /**
   * Candidates for composer.mention (section 16.6): command entries call an extension command, tool entries call CLI plugins/mentionItems
   * (needs a session; a draft uses a warmed-up session). No cancellation is designed: seq is returned as is, and the Renderer adopts only the latest one. Errors are folded into the code in the result.
   */
  provideMentionItems(input: ProvideMentionItemsInput): Promise<MentionItemsResult>;
  /** Reload extensions: via parentPort ask Main to reset the crash budget and restart the extension process, and re-read the static table. */
  reload(): Promise<void>;
  /**
   * Report the on-screen session (3 Renderer report): the whole report is sent when the pane, draft, focus or the draft's selected model changes.
   * The Window Host keeps only the latest one.
   */
  reportWorkbench(report: WorkbenchReport): Promise<void>;
  /** Report the App environment (3 Renderer report, section 16.11): called when the language changes. The Window Host keeps only the latest one. */
  reportEnv(env: ExtensionEnv): Promise<void>;
  /**
   * Log snapshot (section 16.8): the owner of the buffer is Main's supervisor; this service requests it from Main and forwards it as is, keeping no copy.
   * With sinceSeq, only the entries after it are wanted (the Renderer fills in when it finds seq discontinuous).
   */
  getLogs(input: GetExtensionLogsInput): Promise<ExtensionLogsSnapshot>;
  /** Subscribe to appended logs: Main sends one batch per event-loop round, and this service only forwards. No replay on subscribe; subscribe first, then getLogs. */
  onDynamicLogs(input?: undefined): Event<ExtensionLogEntry[]>;
}

export const IExtensionsService = createServiceDescriptor<IExtensionsService>(
  ServiceChannels.Extensions,
);
