import { BufferReader, BufferWriter, deserialize, serialize, VSBuffer } from "@spark/rpc";
import { join } from "node:path";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import {
  InternalChannels,
  PlatformChannels,
  ServiceChannels,
  buildRemoteHostWorkspaceIdentity,
  parseRemoteWorkspaceIdentity,
  remoteHostIdFromWorkspaceIdentity,
} from "@spark/shared";
import {
  TID_SETTINGS_BACK_BUTTON,
  TID_TASK_ITEM,
  TID_WORKSPACE_FILE_TREE_PANEL,
  TID_WORKSPACE_FILE_TREE_REFRESH_BUTTON,
  TID_WORKSPACE_FILE_TREE_ROW,
  testId,
} from "@spark/shared/test-ids";
import type { ProjectTree } from "@spark/services";
import { clearAppData, clickTestIdByDom } from "#e2e/helpers/desktop-app";
import { getToastMessages } from "#e2e/helpers/conversation-session-toast";
import {
  ensureProjectExpanded,
  projectSectionSelector,
  selectRemoteProjectDirectory,
  startDraftFromProject,
} from "#e2e/helpers/project-sidebar";
import {
  callHandoffHost,
  installHandoffRpcProbe,
  restoreHandoffProbes,
} from "#e2e/helpers/remote-project-handoff-probe";
import {
  connectRemoteSourceFromSettings,
  disconnectRemoteSource,
  waitForDeviceStatus,
} from "#e2e/helpers/remote-project-actions";
import {
  execInRemoteContainer,
  readRemoteDockerContainer,
} from "#e2e/helpers/remote-docker-target";
import {
  connectSSHWorkspace,
  prepareSSHConnectionPage,
  readRemoteTabSnapshot,
  readSSHRuntimeConfig,
  waitForRemoteTab,
} from "#e2e/helpers/ssh-remote-p0";
import {
  getV4ConversationState,
  prepareV4ConversationE2E,
  waitForV4ConversationState,
} from "#e2e/helpers/v4-conversation";
import { selectTaskOrganizeMode } from "#e2e/helpers/workspace-agent-warmup";

// RPN-18 (2026-10-20 user log regression): when the Source is online and there is no project session in the window, clicking a remote task, first-connection
// Provisioning can take more than ten seconds. Clicking again in the meantime once caused: the duplicate connect was rejected by Main ("No renderer
// attachment available yet"), the old click released the shared session after the connection later succeeded, and the latest click also failed.
// RPN-19 (ZCT-2117174788253970432): clicking a task of the same project while the project auto-reconnects after the device recovers, navigation once created another connection,
// racing the reconnect to write the tab, reporting project.workspace-identity-mismatch or leaving a session nobody reclaims. Now navigation waits for the reconnect to complete and reuses it.
// RPN-20: clicking a task during a recoverable disconnect of the Source, navigation once connected to the device immediately and reported the same error; now it opens the task after recovery completes.
// RPN-21: the project reconnect starts only after navigation has already built its own connection (narrow window). Verify that after the two entries are arbitrated by owner only one session remains,
// and the navigation results (task, file tree) land on the online owner, and the reclaimed side does not affect later reads and writes.
// RPN-22: after the Source recovers Main's delivery of the new-generation attachment fails, the window was once stuck at "connecting" and clicking a task waited forever;
// now Main publishes the terminating disconnect of the old session, and clicking a task builds its own connection as an ordinary click and opens it.
// RPN-23: the same failure can also be triggered by the ready timeout; when the renderer handles the port only after the timeout it has already registered the new-generation session,
// navigation once found this invalidated session: clicking a task reported "remote workspace session not found", and viewing files read a closed connection.
// RPN-24: viewing files blocks the file panel only at the end, and an old request superseded by a later view would still connect and bind the directory: after the reconnect ends switch
// the current tab back to the old directory; on a first connection of the same device it would also take over the connection first, making the latest view report project.navigation-cancelled.
const CASE_MARKER = "E2E_RPN18_CONCURRENT_REMOTE_TASK_NAVIGATION";
const artifactDir = join(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/rpn-18-concurrent-remote-task-navigation",
);
const ERROR_TOAST = /Error:|renderer attachment|navigation-cancelled/u;
type Handler = (...args: unknown[]) => Promise<unknown>;
interface ConnectRemoteResult {
  success: boolean;
  sessionId?: string;
  error?: string;
}
/**
 * none does not hold back; all holds back the results of all calls; from-reconnect holds back the result of the first project reconnect and the calls after it,
 * and the reconnect is stopped before it starts, released by the case's `start`. nav-first: the first project reconnect is injected with a failure (keeping the tab disconnected,
 * the device online); a connection with no specified directory after `armNav` stops before it starts, and later project reconnects connect as usual but have their results held back.
 */
type ConnectHoldMode = "none" | "all" | "from-reconnect" | "nav-first";
interface ConnectProbeCall {
  requestId: string | null;
  workspacePath: string | null;
  connectTrigger: string | null;
  sessionId: string | null;
  started: boolean;
  settled: boolean;
  injected: boolean;
}
declare global {
  interface Window {
    __rpn18ScopedPorts?: Map<string, MessagePort>;
    __rpn18ScopedPortListener?: (event: MessageEvent) => void;
    __rpn18ConnectHostRequests?: { count: number; restore(): void };
    /** The scoped port → logical session the renderer received; records the registration order, used to confirm the race precondition. */
    __rpn21PortSessions?: WeakMap<MessagePort, string>;
    __rpn21SessionOrder?: string[];
    __rpn21Readdir?: { counts: Record<string, number>; restore(): void };
    /** The logical session corresponding to the scoped port the renderer closed (when a session is unregistered its port is closed). */
    __rpn23ClosedPorts?: { sessions: string[]; restore(): void };
  }
  var __rpn20ReconnectedEvents: { held: number; release(): void } | undefined;
  var __rpn22PortDelivery: { failed: boolean; restore(): void } | undefined;
  var __rpn23ReadyAck:
    | { held: Array<{ sessionId: string; attachmentId: string }>; release(): void }
    | undefined;
  var __rpn18ConnectProbe:
    | {
        calls: number;
        held: number;
        entries: ConnectProbeCall[];
        armNav(): void;
        start(index: number): void;
        release(index?: number): void;
        restore(): void;
        duplicate(): Promise<unknown>;
      }
    | undefined;
}

/** Cut only the SSH session of Desktop (user dev), triggering the recoverable disconnect after the Source transport is interrupted. */
async function severDesktopSshSessions(container: string): Promise<void> {
  const script = [
    "target_uid=$(id -u dev)",
    'for d in /proc/[0-9]*; do p=${d#/proc/}; [ "$p" = 1 ] && continue',
    "c=$(tr '\\0' ' ' < \"$d/cmdline\" 2>/dev/null) || continue; case \"$c\" in *sshd*) ;; *) continue;; esac",
    'uid=$(awk \'/^Uid:/ {print $2}\' "$d/status"); [ "$uid" = "$target_uid" ] || continue',
    'parent=$(awk \'{print $4}\' "$d/stat"); kill -9 "$p" 2>/dev/null',
    '[ "$parent" != 1 ] && kill -9 "$parent" 2>/dev/null; done; true',
  ].join("; ");
  await execInRemoteContainer(container, ["sh", "-c", script], { user: "0" });
}

/**
 * Hold back the RemoteSessionReconnected that Main sends to the window: the Source is back online, the new-generation session's port has been pushed to the
 * renderer, the tab still keeps the old id, and the sidebar is still "connecting". Provisioning before the new generation is very long on WSL, and this stretches that window.
 */
async function holdSessionReconnectedEvents() {
  await browser.electron.execute((electron, channel) => {
    globalThis.__rpn20ReconnectedEvents?.release();
    const held: Array<() => void> = [];
    const restores = electron.BrowserWindow.getAllWindows().map(({ webContents }) => {
      const original = webContents.send;
      webContents.send = (sent: string, ...args: unknown[]) => {
        if (sent !== channel) return original.call(webContents, sent, ...args);
        held.push(() => original.call(webContents, sent, ...args));
      };
      return () => {
        webContents.send = original;
      };
    });
    globalThis.__rpn20ReconnectedEvents = {
      get held() {
        return held.length;
      },
      release() {
        for (const restore of restores) restore();
        for (const send of held.splice(0)) send();
        delete globalThis.__rpn20ReconnectedEvents;
      },
    };
  }, PlatformChannels.RemoteSessionReconnected);
}

/**
 * Make Main's next delivery of a scoped port to the window fail, simulating the renderer attachment
 * delivery/ready failure when the Source recovers with a new generation (for example a busy renderer causing a ready timeout). Affects only the next delivery.
 */
async function failNextScopedPortDelivery() {
  await browser.electron.execute((electron, channel) => {
    globalThis.__rpn22PortDelivery?.restore();
    const restores = electron.BrowserWindow.getAllWindows().map(({ webContents }) => {
      const original = webContents.postMessage;
      webContents.postMessage = function (sent: string, ...args: unknown[]) {
        const delivery = globalThis.__rpn22PortDelivery;
        if (sent === channel && delivery && !delivery.failed) {
          delivery.failed = true;
          throw new Error("E2E injected scoped port delivery failure");
        }
        return Reflect.apply(original, webContents, [sent, ...args]);
      } as typeof original;
      return () => {
        webContents.postMessage = original;
      };
    });
    globalThis.__rpn22PortDelivery = {
      failed: false,
      restore() {
        for (const restore of restores) restore();
        delete globalThis.__rpn22PortDelivery;
      },
    };
  }, InternalChannels.ScopedServicePort);
}

const restoreScopedPortDelivery = () =>
  browser.electron.execute(() => globalThis.__rpn22PortDelivery?.restore());

/**
 * Hold back the first new-generation session ready ACK that Main receives, and hand it to Main when the case releases it: the port is delivered as usual and the renderer has registered it,
 * Main first gives up the new generation on the ready timeout, and the ACK arrives afterwards. Simulates a busy renderer handling the port only after the timeout.
 */
async function holdCandidateReadyAck(previousSessionId: string) {
  await browser.electron.execute(
    (electron, channel, previous) => {
      globalThis.__rpn23ReadyAck?.release();
      const ipc = electron.ipcMain;
      const listeners = ipc.listeners(channel) as Array<(...args: unknown[]) => void>;
      const held: Array<{ sessionId: string; attachmentId: string }> = [];
      const heldArgs: unknown[][] = [];
      const wrapper = (...args: unknown[]) => {
        const payload = args[1] as { sessionId?: string; attachmentId?: string } | undefined;
        if (heldArgs.length === 0 && payload?.sessionId && payload.sessionId !== previous) {
          held.push({ sessionId: payload.sessionId, attachmentId: payload.attachmentId ?? "" });
          heldArgs.push(args);
          return;
        }
        for (const listener of listeners) listener(...args);
      };
      ipc.removeAllListeners(channel);
      ipc.on(channel, wrapper);
      globalThis.__rpn23ReadyAck = {
        held,
        release() {
          ipc.removeListener(channel, wrapper);
          for (const listener of listeners) ipc.on(channel, listener);
          for (const args of heldArgs.splice(0))
            for (const listener of listeners) listener(...args);
          delete globalThis.__rpn23ReadyAck;
        },
      };
    },
    InternalChannels.ScopedServicePortReady,
    previousSessionId,
  );
}

const heldReadyAcks = () =>
  browser.electron.execute(() => [...(globalThis.__rpn23ReadyAck?.held ?? [])]);
const releaseReadyAck = () => browser.electron.execute(() => globalThis.__rpn23ReadyAck?.release());

/** Record which logical sessions' scoped ports the renderer closed: unregistering a session closes its port. */
async function watchClosedScopedPorts() {
  await browser.execute(() => {
    window.__rpn23ClosedPorts?.restore();
    const original = MessagePort.prototype.close;
    const sessions: string[] = [];
    MessagePort.prototype.close = function () {
      const sessionId = window.__rpn21PortSessions?.get(this);
      if (sessionId) sessions.push(sessionId);
      Reflect.apply(original, this, []);
    };
    window.__rpn23ClosedPorts = {
      sessions,
      restore() {
        MessagePort.prototype.close = original;
        delete window.__rpn23ClosedPorts;
      },
    };
  });
}

const closedPortSessions = () =>
  browser.execute(() => [...(window.__rpn23ClosedPorts?.sessions ?? [])]);

const heldReconnectedEvents = () =>
  browser.electron.execute(() => globalThis.__rpn20ReconnectedEvents?.held ?? 0);
const releaseReconnectedEvents = () =>
  browser.electron.execute(() => globalThis.__rpn20ReconnectedEvents?.release());

/** Record the remote scoped ports the renderer received, for the case to write history task fixtures on the remote (no model request sent). */
async function captureScopedPorts() {
  await browser.execute((channel) => {
    const ports = new Map<string, MessagePort>();
    const portSessions = new WeakMap<MessagePort, string>();
    const sessionOrder: string[] = [];
    const listener = (event: MessageEvent) => {
      const data = event.data as
        | { type?: string; workspaceIdentity?: string; sessionId?: string }
        | undefined;
      if (data?.type !== channel || !event.ports[0]) return;
      if (data.workspaceIdentity) ports.set(data.workspaceIdentity, event.ports[0]);
      if (data.sessionId) {
        portSessions.set(event.ports[0], data.sessionId);
        if (!sessionOrder.includes(data.sessionId)) sessionOrder.push(data.sessionId);
      }
    };
    window.__rpn18ScopedPorts = ports;
    window.__rpn21PortSessions = portSessions;
    window.__rpn21SessionOrder = sessionOrder;
    window.__rpn18ScopedPortListener = listener;
    window.addEventListener("message", listener);
  }, InternalChannels.ScopedServicePort);
}

let fixtureRequestId = -18_000;
async function callRemoteFixture<T>(
  identity: string,
  channel: string,
  command: string,
  args: unknown[],
): Promise<T> {
  const id = fixtureRequestId--;
  const writer = new BufferWriter();
  serialize(writer, [100, id, channel, command]);
  serialize(writer, args);
  const prefixes = [201, 202, 203].map((type) => {
    const prefix = new BufferWriter();
    serialize(prefix, [type, id]);
    return Array.from(prefix.buffer.buffer);
  });
  const reply = await browser.execute(
    (workspaceIdentity, request, signatures) => {
      const port = window.__rpn18ScopedPorts?.get(workspaceIdentity);
      if (!port) throw new Error(`Scoped port unavailable: ${workspaceIdentity}`);
      return new Promise<number[]>((resolve) => {
        const receive = (event: MessageEvent) => {
          if (
            !(event.data instanceof Uint8Array) ||
            !signatures.some((prefix) => prefix.every((byte, index) => event.data[index] === byte))
          )
            return;
          port.removeEventListener("message", receive);
          resolve(Array.from(event.data));
        };
        port.addEventListener("message", receive);
        port.postMessage(Uint8Array.from(request));
      });
    },
    identity,
    Array.from(writer.buffer.buffer),
    prefixes,
  );
  const reader = new BufferReader(VSBuffer.wrap(Uint8Array.from(reply)));
  const header = deserialize(reader) as [number, number];
  const body = deserialize(reader);
  if (header[0] !== 201) throw new Error(typeof body === "string" ? body : body.message);
  return body as T;
}

/** An empty createSession is only a draft; use the public history import to build a formal task on the remote, sending no model request. */
async function createRemoteHistoryTask(target: {
  workspacePath: string;
  workspaceIdentity: string;
  projectId: string;
}): Promise<string> {
  const created = await callRemoteFixture<{ session: { sessionId: string } }>(
    target.workspaceIdentity,
    ServiceChannels.SparkAgent,
    "createSession",
    [
      {
        ...target,
        persistence: "immediate",
        importedHistory: {
          source: "claudeCode",
          title: `${CASE_MARKER}${target.workspacePath}`,
          messages: [
            { role: "user", content: CASE_MARKER },
            { role: "assistant", content: "Fixture ready" },
          ],
        },
      },
    ],
  );
  const taskId = created.session.sessionId;
  await callRemoteFixture(target.workspaceIdentity, ServiceChannels.SparkTask, "resumeTask", [
    { taskId, workspacePath: target.workspacePath, workspaceIdentity: target.workspaceIdentity },
  ]);
  return taskId;
}

/**
 * Wrap Main's ConnectRemote: count the renderer-initiated calls; when held back the real connection completes as usual and only the returned result is held back,
 * simulating the long wait of first-connection Provisioning. Each call has its own barrier: `release(i)` releases only the i-th,
 * and with no argument releases all and no longer holds back afterwards. `duplicate` replays one real ConnectRemote with the first request's window context and a new requestId,
 * simulating another entry connecting concurrently during the first connection (not counted in the renderer count).
 */
async function installConnectProbe(options: { hold: ConnectHoldMode }) {
  await browser.electron.execute(
    (electron, channel, mode) => {
      globalThis.__rpn18ConnectProbe?.restore();
      const handlers = (electron.ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers;
      const original = handlers.get(channel);
      if (!original) throw new Error("Remote connection handler is unavailable");
      const starts: Array<() => void> = [];
      const releases: Array<() => void> = [];
      let releasedAll = false;
      let holding = mode === "all";
      let navArmed = false;
      let injectedReconnectFailure = false;
      let firstArgs: unknown[] | undefined;
      const probe = {
        calls: 0,
        held: 0,
        entries: [] as ConnectProbeCall[],
        armNav() {
          navArmed = true;
        },
        start(index: number) {
          starts[index]?.();
        },
        release(index?: number) {
          if (index !== undefined) return releases[index]?.();
          releasedAll = true;
          // Only held-back calls have a start, and the array has holes; forEach skips holes.
          for (const gates of [starts, releases]) gates.forEach((release) => release());
        },
        restore() {
          probe.release();
          handlers.set(channel, original);
          delete globalThis.__rpn18ConnectProbe;
        },
        duplicate() {
          if (!firstArgs) throw new Error("No ConnectRemote request to replay");
          const [event, payload] = firstArgs;
          return original(event, {
            ...(payload as Record<string, unknown>),
            requestId: crypto.randomUUID(),
          });
        },
      };
      handlers.set(channel, async (...args) => {
        probe.calls++;
        firstArgs ??= args;
        const payload = (args[1] ?? {}) as {
          requestId?: string;
          workspacePath?: string;
          connectTrigger?: string;
        };
        const reconnect = payload.connectTrigger === "reconnect";
        holding ||= mode === "from-reconnect" && reconnect;
        const hold = holding && !releasedAll;
        const entry: ConnectProbeCall = {
          requestId: payload.requestId ?? null,
          workspacePath: payload.workspacePath ?? null,
          connectTrigger: payload.connectTrigger ?? null,
          sessionId: null,
          started: false,
          settled: false,
          injected: false,
        };
        const index = probe.entries.push(entry) - 1;
        // nav-first's first project reconnect fails directly: the tab stays disconnected, the device stays online, and the sidebar has no "connecting".
        if (mode === "nav-first" && reconnect && !injectedReconnectFailure) {
          injectedReconnectFailure = true;
          Object.assign(entry, { injected: true, started: true, settled: true });
          return { success: false, error: "E2E injected reconnect failure" };
        }
        const barrier = new Promise<void>((resolve) => {
          releases[index] = resolve;
        });
        const holdStart =
          mode === "nav-first"
            ? navArmed && !reconnect && !releasedAll
            : hold && reconnect && mode === "from-reconnect";
        const holdResult = mode === "nav-first" ? reconnect && !releasedAll : hold;
        // Main pushes the session to the renderer store before returning the result; when only the result is held back, a later navigation reuses it directly.
        // The reconnect stops before it starts, and is released after navigation also initiates a connection, so the two connections are in flight at once like a long Provisioning.
        if (holdStart)
          await new Promise<void>((resolve) => {
            starts[index] = resolve;
          });
        entry.started = true;
        const [result] = await Promise.allSettled([original(...args)]);
        if (result.status === "fulfilled")
          entry.sessionId = (result.value as ConnectRemoteResult | undefined)?.sessionId ?? null;
        entry.settled = true;
        probe.held++;
        if (holdResult) await barrier;
        if (result.status === "rejected") throw result.reason;
        return result.value;
      });
      globalThis.__rpn18ConnectProbe = probe;
    },
    PlatformChannels.ConnectRemote,
    options.hold,
  );
}

const connectProbe = () =>
  browser.electron.execute(() => ({
    calls: globalThis.__rpn18ConnectProbe?.calls ?? 0,
    held: globalThis.__rpn18ConnectProbe?.held ?? 0,
    entries: globalThis.__rpn18ConnectProbe?.entries ?? [],
  }));

/** Wait for the first call that meets the condition; for settled also require the real connection to have completed, and return its sessionId. */
async function waitForConnectCall(
  match: (entry: ConnectProbeCall, index: number) => boolean,
  timeoutMsg: string,
  options: { settled?: boolean } = {},
): Promise<{ index: number; sessionId: string | null }> {
  let found: { index: number; sessionId: string | null } | undefined;
  await browser.waitUntil(
    async () => {
      const { entries } = await connectProbe();
      const index = entries.findIndex(match);
      const entry = entries[index];
      if (!entry || (options.settled && !entry.settled)) return false;
      if (options.settled && !entry.sessionId)
        throw new Error(`${timeoutMsg}：连接失败 ${JSON.stringify(entry)}`);
      found = { index, sessionId: entry.sessionId };
      return true;
    },
    { timeout: 120_000, interval: 100, timeoutMsg: `${CASE_MARKER}: ${timeoutMsg}` },
  );
  return found!;
}

const startConnect = (index: number) =>
  browser.electron.execute((_electron, i) => globalThis.__rpn18ConnectProbe?.start(i), index);
const releaseConnect = (index: number) =>
  browser.electron.execute((_electron, i) => globalThis.__rpn18ConnectProbe?.release(i), index);
const armNavHold = () => browser.electron.execute(() => globalThis.__rpn18ConnectProbe?.armNav());
const readSessionOrder = () => browser.execute(() => [...(window.__rpn21SessionOrder ?? [])]);

/** Goes through the phone remote control's "reconnect workspace" request: the desktop renderer initiates the project reconnect through the same reconnect helper. */
async function requestWorkspaceReconnectFromMobile(workspaceKey: string) {
  await browser.electron.execute(
    (electron, channel, key) => {
      for (const win of electron.BrowserWindow.getAllWindows())
        if (!win.isDestroyed())
          win.webContents.send(channel, {
            requestId: `e2e-rpn21-${Date.now()}`,
            workspaceKey: key,
          });
    },
    PlatformChannels.WebRemoteControlReconnectWorkspace,
    workspaceKey,
  );
}

/** Count by scoped port which logical session the file tree readdir goes through. */
async function countReaddirBySession() {
  await browser.execute((channel) => {
    window.__rpn21Readdir?.restore();
    const original = MessagePort.prototype.postMessage;
    const counts: Record<string, number> = {};
    MessagePort.prototype.postMessage = function (message: unknown, options?: unknown) {
      if (message instanceof Uint8Array) {
        const text = new TextDecoder().decode(message);
        if (text.includes(channel) && text.includes("readdir")) {
          const sessionId = window.__rpn21PortSessions?.get(this) ?? "unknown";
          counts[sessionId] = (counts[sessionId] ?? 0) + 1;
        }
      }
      Reflect.apply(original, this, options === undefined ? [message] : [message, options]);
    };
    window.__rpn21Readdir = {
      counts,
      restore() {
        MessagePort.prototype.postMessage = original;
        delete window.__rpn21Readdir;
      },
    };
  }, ServiceChannels.File);
}

const readReaddirCounts = () => browser.execute(() => ({ ...window.__rpn21Readdir?.counts }));

async function waitForFileTreeRow(path: string, timeoutMsg: string, timeout = 30_000) {
  await browser.waitUntil(
    () =>
      browser.execute(
        (rowTestId) =>
          Array.from(document.querySelectorAll<HTMLElement>("[data-testid]")).some(
            (element) => element.dataset.testid === rowTestId,
          ),
        testId(TID_WORKSPACE_FILE_TREE_ROW, path),
      ),
    { timeout, interval: 200, timeoutMsg: `${CASE_MARKER}: ${timeoutMsg}` },
  );
}

async function clickFileTreeRow(path: string) {
  await browser.waitUntil(
    () =>
      browser.execute(
        (rowTestId) => {
          const row = Array.from(document.querySelectorAll<HTMLElement>("[data-testid]")).find(
            (element) => element.dataset.testid === rowTestId,
          );
          row?.click();
          return Boolean(row);
        },
        testId(TID_WORKSPACE_FILE_TREE_ROW, path),
      ),
    { timeout: 10_000, timeoutMsg: `${CASE_MARKER}: 文件树没有可点击行 ${path}` },
  );
}

/** The hover layer intercepts WebDriver clicks, so the view files button is clicked via the DOM. */
const clickProjectFilesButton = (path: string) =>
  browser.execute((selector) => {
    const button = document.querySelector<HTMLElement>(
      `${selector} [data-testid="virtual-project-files"]`,
    );
    button?.click();
    return Boolean(button);
  }, projectSectionSelector(path));

/** Count the connectHost requests sent by sidebar navigation, as a definite signal that "the later click has reached the connecting stage". */
async function countConnectHostRequests() {
  await browser.execute((channel) => {
    const original = MessagePort.prototype.postMessage;
    const counter = {
      count: 0,
      restore() {
        MessagePort.prototype.postMessage = original;
        delete window.__rpn18ConnectHostRequests;
      },
    };
    MessagePort.prototype.postMessage = function (message: unknown, options?: unknown) {
      if (message instanceof Uint8Array) {
        const text = new TextDecoder().decode(message);
        if (text.includes(channel) && text.includes("connectHost")) counter.count++;
      }
      Reflect.apply(original, this, options === undefined ? [message] : [message, options]);
    };
    window.__rpn18ConnectHostRequests = counter;
  }, ServiceChannels.RemoteProjects);
}

const connectHostRequests = () =>
  browser.execute(() => window.__rpn18ConnectHostRequests?.count ?? 0);

/** This run's Main logs (including Host forwarded lines), concatenated sorted by file name. */
async function readMainLogLines(): Promise<string[]> {
  const directory = await browser.electron.execute(() => process.env.SPARK_E2E_RUNTIME_LOG_DIR);
  if (!directory) throw new Error(`${CASE_MARKER}: 缺少本次 Main 日志目录`);
  const files = (await readdir(directory)).filter((name) => name.endsWith(".log")).sort();
  const contents = await Promise.all(files.map((name) => readFile(join(directory, name), "utf8")));
  // Drop the trailing empty string: the line count is often used as the baseline of "later new logs", and counting one extra line would miss the first one right after.
  return contents.join("").split("\n").filter(Boolean);
}

async function waitForMainLog(
  fromLine: number,
  pattern: RegExp,
  timeoutMsg: string,
  timeout = 60_000,
): Promise<void> {
  await browser.waitUntil(
    async () => (await readMainLogLines()).slice(fromLine).some((line) => pattern.test(line)),
    { timeout, interval: 50, timeoutMsg },
  );
}

/** Closing a project tab releases the logical session in the window; wait for the Host to return to 0 sessions, and only then does the next click go through the full first connection. */
async function closeWorkspaceTabs(identities: string[]) {
  const fromLine = (await readMainLogLines()).length;
  let releasesSession = false;
  for (const identity of identities) {
    releasesSession ||= Boolean((await readRemoteTabSnapshot(identity)).remoteSessionId);
    await browser.execute((workspaceIdentity) => {
      const store = (
        window as Window & {
          __zcodeTabStoreE2E?: {
            getState(): {
              tabs: Array<{ id: string; workspaceIdentity?: string }>;
              closeTab(id: string, origin?: "user-close"): void;
            };
          };
        }
      ).__zcodeTabStoreE2E;
      const tab = store
        ?.getState()
        .tabs.find((item) => item.workspaceIdentity === workspaceIdentity);
      if (!store || !tab) throw new Error(`Missing remote workspace tab: ${workspaceIdentity}`);
      store.getState().closeTab(tab.id, "user-close");
    }, identity);
    await browser.waitUntil(
      async () => (await readRemoteTabSnapshot(identity)).workspaceIdentity === null,
      { timeout: 30_000, timeoutMsg: `${CASE_MARKER}: 远程项目 tab 没有关闭 ${identity}` },
    );
  }
  // When the previous case failed it may leave a disconnected tab with no session; closing it does not release a session, and there is no such log.
  if (!releasesSession) return;
  await waitForMainLog(
    fromLine,
    /reason=remote-session-disposed, .*logicalSessions=0/u,
    `${CASE_MARKER}: 关闭 tab 后 Host 仍有 logical session`,
  );
}

/** Each scenario starts independently: close the leftover project tab, and confirm by the Host's latest topology that the window has no logical session. */
async function resetRemoteTabs(identities: string[]) {
  const open: string[] = [];
  for (const identity of identities)
    if ((await readRemoteTabSnapshot(identity)).workspaceIdentity === identity) open.push(identity);
  if (open.length > 0) await closeWorkspaceTabs(open);
  const topology = (await readMainLogLines())
    .filter((line) => /window Host topology, reason=/u.test(line))
    .at(-1);
  expect(topology).toMatch(/logicalSessions=0/u);
}

async function expectNoErrorToasts() {
  expect((await getToastMessages()).filter((text) => ERROR_TOAST.test(text))).toEqual([]);
}

/** Return once the task opens or an error prompt appears; the error prompt is reported before "task not opened", so the failure reason is directly readable. */
async function waitForTaskOpenedWithoutError(taskId: string, timeoutMsg: string) {
  await browser.waitUntil(
    async () =>
      (await getV4ConversationState()).taskId === taskId ||
      (await getToastMessages()).some((text) => ERROR_TOAST.test(text)),
    { timeout: 60_000, interval: 200, timeoutMsg: `${CASE_MARKER}: ${timeoutMsg}` },
  );
  await expectNoErrorToasts();
}

async function saveArtifact(name: string) {
  await mkdir(artifactDir, { recursive: true });
  await browser.saveScreenshot(join(artifactDir, name));
}

describe(`${CASE_MARKER}: 连接在途时并发打开同设备下的远程任务`, () => {
  const projectA = { path: "", identity: "", taskId: "" };
  const projectB = { path: "", identity: "", taskId: "" };

  before(async function () {
    this.timeout(15 * 60_000);
    const config = readSSHRuntimeConfig(CASE_MARKER);
    [projectA.path, projectB.path] = config.workspacePaths as [string, string];
    await prepareSSHConnectionPage(CASE_MARKER);
    await prepareV4ConversationE2E({ skipProvider: true });
    await captureScopedPorts();
    const connected = await connectSSHWorkspace({
      caseMarker: CASE_MARKER,
      config,
      workspacePath: projectA.path,
    });
    if (!connected.workspaceIdentity) throw new Error(`${CASE_MARKER}: 项目 A 缺少 identity`);
    projectA.identity = connected.workspaceIdentity;
    const hostId = remoteHostIdFromWorkspaceIdentity(projectA.identity);
    if (!hostId) throw new Error(`${CASE_MARKER}: 无法从 identity 解析设备`);
    await installHandoffRpcProbe();
    await selectTaskOrganizeMode(["项目", "Project"]);

    // A second project on the same device: the Host reuses the session per device for connections with no specified directory, and rapid clicks across projects share the same connection.
    await $('[data-testid="project-section"]').moveTo();
    await $('[data-testid="virtual-project-add"]').click();
    await $('[data-testid="virtual-project-name"]').waitForDisplayed();
    await $('[data-testid="virtual-project-device"]').click();
    await $(`[role="option"][data-device-id=${JSON.stringify(hostId)}]`).click();
    await selectRemoteProjectDirectory(projectB.path);
    await $('[data-testid="virtual-project-name"]').setValue(projectB.path.split("/").at(-1)!);
    await $('[data-testid="virtual-project-save"]').click();
    await $('[data-testid="project-folder-trust-confirm"]').waitForDisplayed();
    await $('[data-testid="project-folder-trust-confirm"]').click();
    await ensureProjectExpanded(projectB.path);
    // A remote project draft is recorded by workspace identity; when only a path is passed the helper would wait for the wrong draft key.
    projectB.identity = buildRemoteHostWorkspaceIdentity(hostId, projectB.path);
    await startDraftFromProject(projectB.path, { workspaceIdentity: projectB.identity });
    await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: projectB.identity,
      expectedPath: projectB.path,
    });

    const tree = await callHandoffHost<ProjectTree>(ServiceChannels.Project, "readTree", [
      { hostId },
    ]);
    for (const project of [projectA, projectB]) {
      const entry = tree.projects.find((item) =>
        item.roots.some((root) => root.rootPath === project.path),
      );
      if (!entry) throw new Error(`${CASE_MARKER}: 找不到远程项目 ${project.path}`);
      project.taskId = await createRemoteHistoryTask({
        workspacePath: project.path,
        workspaceIdentity: project.identity,
        projectId: entry.id,
      });
    }

    // Reproduction scene: the Source stays online, and only the project tab is closed to release the logical session in the window;
    // do not go through active disconnect, to avoid the auto recovery when the Source comes back online mixing in an extra connection.
    await closeWorkspaceTabs([projectA.identity, projectB.identity]);
    for (const project of [projectA, projectB]) {
      await ensureProjectExpanded(project.path);
      await $(`[data-testid="${testId(TID_TASK_ITEM, project.taskId)}"]`).waitForDisplayed({
        timeout: 30_000,
      });
    }
    await countConnectHostRequests();
  });

  afterEach(async function () {
    await releaseReconnectedEvents().catch(() => undefined);
    await restoreScopedPortDelivery().catch(() => undefined);
    await releaseReadyAck().catch(() => undefined);
    await browser.execute(() => window.__rpn23ClosedPorts?.restore()).catch(() => undefined);
    const probe = await connectProbe().catch((error) => String(error));
    const sessions = await browser
      .execute(() => ({
        order: [...(window.__rpn21SessionOrder ?? [])],
        readdir: { ...window.__rpn21Readdir?.counts },
      }))
      .catch((error) => String(error));
    await browser.execute(() => window.__rpn21Readdir?.restore()).catch(() => undefined);
    const caseName = (this.currentTest?.title.match(/^[\w-]+/u)?.[0] ?? "case").toLowerCase();
    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      join(artifactDir, `${caseName}-sessions.json`),
      JSON.stringify({ probe, sessions }, null, 2),
    );
    await browser.electron
      .execute(() => globalThis.__rpn18ConnectProbe?.restore())
      .catch(() => undefined);
    if (this.currentTest?.state !== "failed") return;
    const name = (this.currentTest.title.match(/^[\w-]+/u)?.[0] ?? "case").toLowerCase();
    await saveArtifact(`${name}-failure.png`);
    await writeFile(join(artifactDir, `${name}-failure.txt`), await $("body").getText());
    await writeFile(
      join(artifactDir, `${name}-connect-probe.json`),
      JSON.stringify(probe, null, 2),
    );
  });

  after(async () => {
    await browser
      .execute(() => window.__rpn18ConnectHostRequests?.restore())
      .catch(() => undefined);
    await browser
      .execute(() => {
        if (window.__rpn18ScopedPortListener)
          window.removeEventListener("message", window.__rpn18ScopedPortListener);
      })
      .catch(() => undefined);
    await restoreHandoffProbes();
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  /** After the first click completes the real connection, hold back the result and click the second task; assert it connects only once and the latest click takes over. */
  async function clickTwiceDuringFirstConnect(first: typeof projectA, second: typeof projectA) {
    await installConnectProbe({ hold: "all" });
    const requestsBefore = await connectHostRequests();
    await clickTestIdByDom(testId(TID_TASK_ITEM, first.taskId));
    await browser.waitUntil(async () => (await connectProbe()).held === 1, {
      timeout: 120_000,
      timeoutMsg: `${CASE_MARKER}: 第一次点击没有完成真实连接`,
    });
    await clickTestIdByDom(testId(TID_TASK_ITEM, second.taskId));
    await browser.waitUntil(async () => (await connectHostRequests()) >= requestsBefore + 2, {
      timeout: 30_000,
      timeoutMsg: `${CASE_MARKER}: 第二次点击没有走到连接阶段`,
    });
    // Negative observation window: the old implementation would send another ConnectRemote right after connectHost returns.
    await browser.pause(2_000);
    expect((await connectProbe()).calls).toBe(1);

    await browser.electron.execute(() => globalThis.__rpn18ConnectProbe?.release());
    const opened = await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: second.identity,
      expectedPath: second.path,
    });
    expect(opened.remoteSessionId).toBeTruthy();
    await waitForV4ConversationState(
      (snapshot) => snapshot.taskId === second.taskId,
      `${CASE_MARKER}: 最后点击的任务没有打开`,
      60_000,
    );
    return opened;
  }

  it("RPN-18a 首连期间连点同一任务：只连接一次、无错误提示，任务打开且连接不被旧点击释放", async function () {
    this.timeout(10 * 60_000);
    await resetRemoteTabs([projectA.identity, projectB.identity]);
    const opened = await clickTwiceDuringFirstConnect(projectA, projectA);
    await saveArtifact("rpn-18a-task-opened.png");
    // Here the old implementation had the superseded click release the shared session; keep a while to confirm the session is not reclaimed.
    await browser.pause(3_000);
    expect((await readRemoteTabSnapshot(projectA.identity)).remoteSessionId).toBe(
      opened.remoteSessionId,
    );
    expect((await connectProbe()).calls).toBe(1);
    await expectNoErrorToasts();
  });

  it("RPN-18b 首连期间先点 A 项目再点同设备 B 项目：只连接一次，B 打开且连接不被 A 释放", async function () {
    this.timeout(10 * 60_000);
    await resetRemoteTabs([projectA.identity, projectB.identity]);
    const opened = await clickTwiceDuringFirstConnect(projectA, projectB);
    await saveArtifact("rpn-18b-task-opened.png");
    await browser.pause(3_000);
    expect((await readRemoteTabSnapshot(projectB.identity)).remoteSessionId).toBe(
      opened.remoteSessionId,
    );
    // The superseded A must not bind its own directory through the shared connection.
    expect((await readRemoteTabSnapshot(projectA.identity)).remoteSessionId).toBeNull();
    expect((await connectProbe()).calls).toBe(1);
    await expectNoErrorToasts();
  });

  it("DRS-RR-11 首连 Provisioning 期间另一入口 join 同一 session：等待同一结果，不报尚无 attachment", async function () {
    this.timeout(10 * 60_000);
    await resetRemoteTabs([projectA.identity, projectB.identity]);
    await installConnectProbe({ hold: "none" });
    const fromLine = (await readMainLogLines()).length;
    await clickTestIdByDom(testId(TID_TASK_ITEM, projectA.taskId));
    // The Host having reported connected = the Main route is established, and the first sync and the first attachment are not yet complete.
    await waitForMainLog(
      fromLine,
      /window Host topology, reason=remote-connected/u,
      `${CASE_MARKER}: 第一次点击没有建立远程连接`,
      120_000,
    );
    const duplicate = (await browser.electron.execute(
      async () => await globalThis.__rpn18ConnectProbe?.duplicate(),
    )) as ConnectRemoteResult;
    expect(duplicate).toMatchObject({ success: true });

    const opened = await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: projectA.identity,
      expectedPath: projectA.path,
    });
    expect(duplicate.sessionId).toBe(opened.remoteSessionId);
    await waitForV4ConversationState(
      (snapshot) => snapshot.taskId === projectA.taskId,
      `${CASE_MARKER}: 任务没有打开`,
      60_000,
    );
    await saveArtifact("drs-rr-11-task-opened.png");

    // Evidence boundary: the join of the duplicate connect must be earlier than the first sync completing, otherwise it did not hit the "no attachment yet" window.
    const lines = (await readMainLogLines()).slice(fromLine);
    const connected = lines.flatMap((line, index) =>
      /window Host topology, reason=remote-connected/u.test(line) ? [index] : [],
    );
    const synced = lines.findIndex((line) =>
      /\[provider-provisioning\] Environment sync completed/u.test(line),
    );
    expect(connected.length).toBeGreaterThanOrEqual(2);
    if (synced < 0 || connected[1]! > synced) {
      throw new Error(`${CASE_MARKER}: 重复 connect 晚于首次同步完成，未命中首连窗口，结论无效`);
    }
    expect(lines.some((line) => /尚无可用 renderer attachment/u.test(line))).toBe(false);
    await browser.pause(3_000);
    expect((await readRemoteTabSnapshot(projectA.identity)).remoteSessionId).toBe(
      opened.remoteSessionId,
    );
    await expectNoErrorToasts();
  });

  /**
   * Reproduction scene: A's tab is already disconnected, and after the device comes back online the Renderer auto reconnects A. The probe stops the reconnect before it starts, simulating the long wait of WSL
   * Provisioning: the tab has no owner yet, and the sidebar shows "connecting". Return this reconnect's index in the probe.
   */
  async function holdProjectReconnect(project: typeof projectA) {
    await resetRemoteTabs([projectA.identity, projectB.identity]);
    // The tab stays on the draft: clicking a task must really switch focus, so that whether the task opens can be observed.
    await startDraftFromProject(project.path, { workspaceIdentity: project.identity });
    await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: project.identity,
      expectedPath: project.path,
    });
    const sourceId = parseRemoteWorkspaceIdentity(project.identity)?.sourceServerId;
    if (!sourceId) throw new Error(`${CASE_MARKER}: 无法从 identity 解析 Source`);
    await disconnectRemoteSource(sourceId, CASE_MARKER, {
      workspaceIdentities: [project.identity],
    });
    const disconnected = await readRemoteTabSnapshot(project.identity);
    expect(disconnected.workspaceIdentity).toBe(project.identity);
    expect(disconnected.remoteSessionId).toBeNull();

    await installConnectProbe({ hold: "from-reconnect" });
    const fromLine = (await readMainLogLines()).length;
    await connectRemoteSourceFromSettings(sourceId, CASE_MARKER);
    await waitForDeviceStatus(sourceId, "online", CASE_MARKER);
    await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON);
    const pending = await waitForConnectCall(
      (entry) => entry.connectTrigger === "reconnect" && entry.workspacePath === project.path,
      `设备上线后没有自动重连 ${project.path}`,
    );
    expect((await readRemoteTabSnapshot(project.identity)).remoteSessionId).toBeNull();
    // When the settings page connects a device it builds a temporary session with no specified directory and releases it right away; click after it is released,
    // to avoid mistaking "navigation joins the temporary session" for "navigation builds another connection". The old session before the disconnect stays in the Host
    // in the closed state, so the session count going to zero cannot be used to judge.
    await browser.waitUntil(
      async () => {
        const settings = (await connectProbe()).entries.slice(0, pending.index);
        const disposed = (await readMainLogLines())
          .slice(fromLine)
          .filter((line) => /window Host topology, reason=remote-session-disposed/u.test(line));
        return settings.every((entry) => entry.settled) && disposed.length >= settings.length;
      },
      {
        timeout: 60_000,
        interval: 200,
        timeoutMsg: `${CASE_MARKER}: 设置页连接的临时 session 没有释放`,
      },
    );
    return pending.index;
  }

  /** Negative observation window after clicking a task: before the navigation's in-flight connection ends, it must not connect the device nor build another connection. */
  async function clickTaskAndExpectWaiting(project: typeof projectA) {
    // Expanding the project may also read the connection; the count covers only after the click.
    await ensureProjectExpanded(project.path);
    const requestsBefore = await connectHostRequests();
    const callsBefore = (await connectProbe()).calls;
    await clickTestIdByDom(testId(TID_TASK_ITEM, project.taskId));
    // The old implementation did connectHost right after the click, and built another connection with no specified directory when no session was found.
    await browser.pause(3_000);
    expect(await connectHostRequests()).toBe(requestsBefore);
    expect((await connectProbe()).calls).toBe(callsBefore);
    await expectNoErrorToasts();
  }

  async function expectSingleSession(project: typeof projectA, owner: string) {
    await browser.pause(3_000);
    expect((await readRemoteTabSnapshot(project.identity)).remoteSessionId).toBe(owner);
    const topology = (await readMainLogLines())
      .filter((line) => /window Host topology, reason=/u.test(line))
      .at(-1);
    expect(topology).toMatch(/logicalSessions=1/u);
    await expectNoErrorToasts();
  }

  it("RPN-19 项目重连在途时点击同一项目的任务：导航等重连完成并复用，不另建连接，任务打开", async function () {
    this.timeout(10 * 60_000);
    const pendingIndex = await holdProjectReconnect(projectA);
    await clickTaskAndExpectWaiting(projectA);

    await startConnect(pendingIndex);
    const reconnect = await waitForConnectCall(
      (_entry, index) => index === pendingIndex,
      "项目 A 的重连没有完成真实连接",
      { settled: true },
    );
    await releaseConnect(reconnect.index);
    await waitForTaskOpenedWithoutError(projectA.taskId, "重连完成后任务没有打开");
    await saveArtifact("rpn-19-task-opened.png");
    // Throughout there is only this one reconnect connection: after waking, navigation reuses it, and sends no ConnectRemote.
    expect((await connectProbe()).entries.slice(pendingIndex + 1)).toEqual([]);
    await expectSingleSession(projectA, reconnect.sessionId!);
  });

  it("RPN-20 Source 可恢复断连期间点击任务：恢复期间不连接设备，恢复后复用换代 session 打开任务", async function () {
    this.timeout(10 * 60_000);
    const container = readRemoteDockerContainer(CASE_MARKER);
    await resetRemoteTabs([projectA.identity, projectB.identity]);
    await startDraftFromProject(projectB.path, { workspaceIdentity: projectB.identity });
    const before = await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: projectB.identity,
      expectedPath: projectB.path,
    });
    await installConnectProbe({ hold: "none" });
    await holdSessionReconnectedEvents();
    const fromLine = (await readMainLogLines()).length;
    await severDesktopSshSessions(container);
    // The Host auto recovers and pushes the new-generation session's port to the renderer, and the new-generation event is held back: the device is online and the task is visible.
    await waitForMainLog(
      fromLine,
      /renderer attachment ready, .*reason=source-server-reconnected/u,
      `${CASE_MARKER}: 传输中断后 Host 没有自动恢复`,
      120_000,
    );
    await browser.waitUntil(async () => (await heldReconnectedEvents()) > 0, {
      timeout: 30_000,
      timeoutMsg: `${CASE_MARKER}: 没有扣住换代事件`,
    });
    // A recoverable disconnect keeps the old id on the tab waiting for the new-generation event; being cleared means it took the terminating disconnect, and the precondition does not hold.
    // The new-generation session is registered, the project row shows online by attached and the task is clickable, but the tab's owner has not yet reconnected.
    expect((await readRemoteTabSnapshot(projectB.identity)).remoteSessionId).toBe(
      before.remoteSessionId,
    );

    await clickTaskAndExpectWaiting(projectB);
    await releaseReconnectedEvents();
    let recovered: string | null | undefined;
    await browser.waitUntil(
      async () => {
        recovered = (await readRemoteTabSnapshot(projectB.identity)).remoteSessionId;
        return Boolean(recovered && recovered !== before.remoteSessionId);
      },
      { timeout: 60_000, interval: 200, timeoutMsg: `${CASE_MARKER}: 项目 B 没有换代恢复` },
    );
    await waitForTaskOpenedWithoutError(projectB.taskId, "恢复完成后任务没有打开");
    await saveArtifact("rpn-20-task-opened.png");
    // Navigation reuses the new-generation session, and sends no ConnectRemote.
    expect((await connectProbe()).calls).toBe(0);
    await expectSingleSession(projectB, recovered!);
  });

  /** After the project tab is connected, actively disconnect the device on the settings page: the tab stays but has no owner, and the device is offline. Return the Source id. */
  async function disconnectProjectTab(project: typeof projectA) {
    await resetRemoteTabs([projectA.identity, projectB.identity]);
    await startDraftFromProject(project.path, { workspaceIdentity: project.identity });
    await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: project.identity,
      expectedPath: project.path,
    });
    const sourceId = parseRemoteWorkspaceIdentity(project.identity)?.sourceServerId;
    if (!sourceId) throw new Error(`${CASE_MARKER}: 无法从 identity 解析 Source`);
    await disconnectRemoteSource(sourceId, CASE_MARKER, {
      workspaceIdentities: [project.identity],
    });
    expect((await readRemoteTabSnapshot(project.identity)).remoteSessionId).toBeNull();
    return sourceId;
  }

  it("RPN-21b 导航自建连接先写入、项目重连后到并让出：查看文件落在在线 owner，回收后文件树仍可读", async function () {
    this.timeout(10 * 60_000);
    const container = readRemoteDockerContainer(CASE_MARKER);
    const dir = `${projectA.path}/E2E_RPN21_DIR`;
    await execInRemoteContainer(container, [
      "sh",
      "-c",
      `mkdir -p '${dir}' && echo ok > '${dir}/inner.txt' && echo ok > '${projectA.path}/E2E_RPN21_ROOT.txt'`,
    ]);
    const sourceId = await disconnectProjectTab(projectA);
    await installConnectProbe({ hold: "nav-first" });
    const fromLine = (await readMainLogLines()).length;
    await connectRemoteSourceFromSettings(sourceId, CASE_MARKER);
    await waitForDeviceStatus(sourceId, "online", CASE_MARKER);
    await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON);
    // The auto reconnect after the device comes online is injected with a failure: the key leaves the set, the tab still has no owner, and the device is online.
    // Root's renderer log is not persisted, so the probe record governs; even if navigation catches up with this failure it only waits for it to end.
    await waitForConnectCall((entry) => entry.injected, "自动重连没有按注入失败结束");
    expect((await readRemoteTabSnapshot(projectA.identity)).remoteSessionId).toBeNull();
    // A settings page connection builds a temporary session with no specified directory and releases it right away; view files after the release, to avoid navigation joining it.
    await browser.waitUntil(
      async () => {
        const settings = (await connectProbe()).entries.filter(
          (entry) => !entry.connectTrigger && !entry.injected,
        );
        const disposed = (await readMainLogLines())
          .slice(fromLine)
          .filter((line) => /window Host topology, reason=remote-session-disposed/u.test(line));
        return settings.every((entry) => entry.settled) && disposed.length >= settings.length;
      },
      {
        timeout: 60_000,
        interval: 200,
        timeoutMsg: `${CASE_MARKER}: 设置页连接的临时 session 没有释放`,
      },
    );

    await countReaddirBySession();
    await armNavHold();
    await ensureProjectExpanded(projectA.path);
    // The view files button of a single-root project opens the file tree directly; the hover layer intercepts WebDriver clicks, so click via the DOM.
    expect(await clickProjectFilesButton(projectA.path)).toBe(true);
    // Navigation has passed the two wait gates (there was no in-flight reconnect then), and stops before its own connection is initiated.
    const nav = await waitForConnectCall(
      (entry) => !entry.connectTrigger && !entry.injected && !entry.started,
      "查看文件没有发起自建连接",
    );
    // Narrow window: navigation's own connection has already started, and only then does another entry start a project reconnect of the same directory.
    await requestWorkspaceReconnectFromMobile(projectA.identity);
    const reconnect = await waitForConnectCall(
      (entry, index) => index > nav.index && entry.connectTrigger === "reconnect",
      "项目重连没有完成真实连接",
      { settled: true },
    );
    await browser.waitUntil(async () => (await readSessionOrder()).includes(reconnect.sessionId!), {
      timeout: 30_000,
      timeoutMsg: `${CASE_MARKER}: 重连 session 没有注册到 renderer`,
    });
    await startConnect(nav.index);
    const navCall = await waitForConnectCall(
      (_entry, index) => index === nav.index,
      "导航自建连接没有完成",
      { settled: true },
    );
    await browser.waitUntil(
      async () =>
        (await readRemoteTabSnapshot(projectA.identity)).remoteSessionId === navCall.sessionId,
      { timeout: 60_000, timeoutMsg: `${CASE_MARKER}: 导航没有先写入 tab owner` },
    );
    // Race precondition: the reconnect's session registers to the renderer first, and the navigation's session registers later but writes to the tab first.
    const order = await readSessionOrder();
    expect(order.indexOf(reconnect.sessionId!)).toBeGreaterThanOrEqual(0);
    expect(order.indexOf(reconnect.sessionId!)).toBeLessThan(order.indexOf(navCall.sessionId!));
    const panel = $(`[data-testid="${TID_WORKSPACE_FILE_TREE_PANEL}"]`);
    await panel.waitForDisplayed({ timeout: 60_000 });
    await waitForFileTreeRow(`${projectA.path}/E2E_RPN21_ROOT.txt`, "文件树没有显示远端文件");
    const beforeYield = await readReaddirCounts();
    await saveArtifact("rpn-21b-files-before-yield.png");

    const yieldLine = (await readMainLogLines()).length;
    await releaseConnect(reconnect.index);
    await waitForMainLog(
      yieldLine,
      /window Host topology, reason=remote-session-disposed, .*logicalSessions=1/u,
      `${CASE_MARKER}: 重连没有让出并回收自己的 session`,
      60_000,
    );
    expect((await readRemoteTabSnapshot(projectA.identity)).remoteSessionId).toBe(
      navCall.sessionId,
    );
    // The reclaimed reconnect session must not affect the file tree: expanding subdirectories and new files after refresh must both be read.
    await clickFileTreeRow(dir);
    await waitForFileTreeRow(`${dir}/inner.txt`, "让出后展开子目录没有读到内容");
    await execInRemoteContainer(container, [
      "sh",
      "-c",
      `echo ok > '${projectA.path}/E2E_RPN21_AFTER.txt'`,
    ]);
    await clickTestIdByDom(TID_WORKSPACE_FILE_TREE_REFRESH_BUTTON);
    await waitForFileTreeRow(`${projectA.path}/E2E_RPN21_AFTER.txt`, "让出后刷新没有读到新文件");
    const afterYield = await readReaddirCounts();
    await saveArtifact("rpn-21b-files-after-yield.png");
    await writeFile(
      join(artifactDir, "rpn-21b-readdir.json"),
      JSON.stringify(
        { reconnect: reconnect.sessionId, nav: navCall.sessionId, order, beforeYield, afterYield },
        null,
        2,
      ),
    );
    await expectSingleSession(projectA, navCall.sessionId!);
    // After yielding, the file tree is read only through the online owner, and no longer uses the reclaimed reconnect session.
    expect(afterYield[reconnect.sessionId!] ?? 0).toBe(beforeYield[reconnect.sessionId!] ?? 0);
  });

  it("RPN-22 Source 恢复换代失败后点击任务：恢复失败按普通点击处理，任务打开", async function () {
    this.timeout(10 * 60_000);
    const container = readRemoteDockerContainer(CASE_MARKER);
    await resetRemoteTabs([projectA.identity, projectB.identity]);
    await startDraftFromProject(projectB.path, { workspaceIdentity: projectB.identity });
    const before = await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: projectB.identity,
      expectedPath: projectB.path,
    });
    await installConnectProbe({ hold: "none" });
    const fromLine = (await readMainLogLines()).length;
    await failNextScopedPortDelivery();
    await severDesktopSshSessions(container);
    // The Host has auto recovered the Source, but Main fails when handing the new-generation session to the window, and only this new-generation session can be reclaimed.
    await waitForMainLog(
      fromLine,
      /Source reconnect attachment failed/u,
      `${CASE_MARKER}: 恢复换代没有按注入失败结束`,
      120_000,
    );
    await restoreScopedPortDelivery();
    await saveArtifact("rpn-22-recovery-failed.png");

    // spec §7: after a recovery failure handle it as an ordinary click - clicking a task should build its own connection and open it, and must not wait forever on an in-flight recovery.
    await ensureProjectExpanded(projectB.path);
    await clickTestIdByDom(testId(TID_TASK_ITEM, projectB.taskId));
    await waitForTaskOpenedWithoutError(projectB.taskId, "恢复换代失败后点击的任务没有打开");
    await saveArtifact("rpn-22-task-opened.png");
    const owner = (await readRemoteTabSnapshot(projectB.identity)).remoteSessionId;
    expect(owner).toBeTruthy();
    expect(owner).not.toBe(before.remoteSessionId);
    await expectSingleSession(projectB, owner!);
  });

  /**
   * Cut SSH, so that the new-generation session, after being registered in the renderer, is reclaimed by Main on the ready timeout, and then hand the ACK to Main.
   * The release result is not asserted here: the pre-fix failure is reported by the later navigation assertion as a user-visible symptom.
   */
  async function failReconnectWithLateReadyAck(project: typeof projectA) {
    const container = readRemoteDockerContainer(CASE_MARKER);
    await execInRemoteContainer(container, [
      "sh",
      "-c",
      `echo ok > '${project.path}/E2E_RPN23_ROOT.txt'`,
    ]);
    await resetRemoteTabs([projectA.identity, projectB.identity]);
    await startDraftFromProject(project.path, { workspaceIdentity: project.identity });
    const before = await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: project.identity,
      expectedPath: project.path,
    });
    const fromLine = (await readMainLogLines()).length;
    await watchClosedScopedPorts();
    await holdCandidateReadyAck(before.remoteSessionId!);
    await severDesktopSshSessions(container);
    await waitForMainLog(
      fromLine,
      /renderer attachment ready timeout/u,
      `${CASE_MARKER}: 换代 session 没有按 ready 超时结束`,
      120_000,
    );
    await waitForMainLog(
      fromLine,
      /Source reconnect attachment failed/u,
      `${CASE_MARKER}: 恢复换代没有按超时失败结束`,
    );
    const [ack] = await heldReadyAcks();
    if (!ack) throw new Error(`${CASE_MARKER}: renderer 没有登记换代 session，未命中竞态前提`);
    expect(await readSessionOrder()).toContain(ack.sessionId);
    const lateAckLine = (await readMainLogLines()).length;
    await releaseReadyAck();
    await waitForMainLog(
      lateAckLine,
      /ignore stale renderer attachment ready/u,
      `${CASE_MARKER}: Main 没有处理迟到的 ready`,
    );
    // When the renderer unregisters a session it closes its port, which is the signal that the window release is complete; if not released, continue to the navigation assertion.
    await browser
      .waitUntil(async () => (await closedPortSessions()).includes(ack.sessionId), {
        timeout: 5_000,
        interval: 50,
      })
      .catch(() => undefined);
    return { previous: before.remoteSessionId!, candidate: ack.sessionId };
  }

  it("RPN-23a 换代 session 已登记但 ready 晚于超时：第一次点击任务即自建连接并打开", async function () {
    this.timeout(10 * 60_000);
    const { previous, candidate } = await failReconnectWithLateReadyAck(projectB);
    await saveArtifact("rpn-23-recovery-failed.png");

    await ensureProjectExpanded(projectB.path);
    await clickTestIdByDom(testId(TID_TASK_ITEM, projectB.taskId));
    await waitForTaskOpenedWithoutError(projectB.taskId, "迟到 ready 后第一次点击的任务没有打开");
    await saveArtifact("rpn-23-task-opened.png");
    const owner = (await readRemoteTabSnapshot(projectB.identity)).remoteSessionId;
    expect(owner).toBeTruthy();
    expect([previous, candidate]).not.toContain(owner);
    expect(await closedPortSessions()).toContain(candidate);
    await expectSingleSession(projectB, owner!);
  });

  it("RPN-23b 换代 session 已登记但 ready 晚于超时：查看文件自建连接，不读失效 session", async function () {
    this.timeout(10 * 60_000);
    const { previous, candidate } = await failReconnectWithLateReadyAck(projectB);

    await countReaddirBySession();
    await ensureProjectExpanded(projectB.path);
    expect(await clickProjectFilesButton(projectB.path)).toBe(true);
    await waitForFileTreeRow(
      `${projectB.path}/E2E_RPN23_ROOT.txt`,
      "迟到 ready 后查看文件没有读到远端文件",
      60_000,
    );
    await saveArtifact("rpn-23-files-opened.png");
    expect((await readReaddirCounts())[candidate] ?? 0).toBe(0);
    const owner = (await readRemoteTabSnapshot(projectB.identity)).remoteSessionId;
    expect(owner).toBeTruthy();
    expect([previous, candidate]).not.toContain(owner);
    expect(await closedPortSessions()).toContain(candidate);
    await expectSingleSession(projectB, owner!);
  });

  /** Negative observation after the old view is invalidated: no device connection, no tab switch, no error prompt, and the file tree is still the later project. */
  async function expectStaleFilesIgnored(latest: typeof projectA, file: string, requests: number) {
    await browser.pause(3_000);
    expect(await connectHostRequests()).toBe(requests);
    expect((await readRemoteTabSnapshot(latest.identity)).activeWorkspaceIdentity).toBe(
      latest.identity,
    );
    await waitForFileTreeRow(`${latest.path}/${file}`, "旧查看失效后文件树不再是后一个项目");
    await expectNoErrorToasts();
  }

  it("RPN-24a 项目重连在途时查看其文件，再查看另一项目：重连结束后旧查看不连接、不切换 tab", async function () {
    this.timeout(10 * 60_000);
    const container = readRemoteDockerContainer(CASE_MARKER);
    const file = "E2E_RPN24A_ROOT.txt";
    await execInRemoteContainer(container, ["sh", "-c", `echo ok > '${projectB.path}/${file}'`]);
    const pendingIndex = await holdProjectReconnect(projectA);

    await ensureProjectExpanded(projectA.path);
    const requestsBefore = await connectHostRequests();
    const callsBefore = (await connectProbe()).calls;
    expect(await clickProjectFilesButton(projectA.path)).toBe(true);
    // Precondition: A's view stays waiting for reconnect, and has not connected the device.
    await browser.pause(3_000);
    expect(await connectHostRequests()).toBe(requestsBefore);
    expect((await connectProbe()).calls).toBe(callsBefore);

    // B has no tab: view files builds its own connection; from-reconnect mode holds back the result, and releases it separately after it completes.
    await ensureProjectExpanded(projectB.path);
    expect(await clickProjectFilesButton(projectB.path)).toBe(true);
    const nav = await waitForConnectCall(
      (entry, index) => index > pendingIndex && !entry.connectTrigger,
      "查看 B 的文件没有发起连接",
      { settled: true },
    );
    await releaseConnect(nav.index);
    await waitForFileTreeRow(`${projectB.path}/${file}`, "B 的文件树没有打开", 60_000);
    const requestsAfterB = await connectHostRequests();

    await startConnect(pendingIndex);
    const reconnect = await waitForConnectCall(
      (_entry, index) => index === pendingIndex,
      "项目 A 的重连没有完成真实连接",
      { settled: true },
    );
    await releaseConnect(reconnect.index);
    await browser.waitUntil(
      async () =>
        (await readRemoteTabSnapshot(projectA.identity)).remoteSessionId === reconnect.sessionId,
      { timeout: 60_000, timeoutMsg: `${CASE_MARKER}: 项目 A 的重连没有写回 tab` },
    );
    // Old implementation: after A's view wakes it does connectHost and bind, switching the current tab back to A and creating a new draft.
    await expectStaleFilesIgnored(projectB, file, requestsAfterB);
    await saveArtifact("rpn-24a-latest-files-kept.png");
  });

  it("RPN-24b 首连期间先查看 A 的文件再查看同设备 B 的文件：只连接一次，B 的文件树打开、无错误提示", async function () {
    this.timeout(10 * 60_000);
    const container = readRemoteDockerContainer(CASE_MARKER);
    const file = "E2E_RPN24B_ROOT.txt";
    await execInRemoteContainer(container, ["sh", "-c", `echo ok > '${projectB.path}/${file}'`]);
    await resetRemoteTabs([projectA.identity, projectB.identity]);
    await installConnectProbe({ hold: "all" });

    const requestsBefore = await connectHostRequests();
    await ensureProjectExpanded(projectA.path);
    expect(await clickProjectFilesButton(projectA.path)).toBe(true);
    await browser.waitUntil(async () => (await connectProbe()).held === 1, {
      timeout: 120_000,
      timeoutMsg: `${CASE_MARKER}: 查看 A 的文件没有完成真实连接`,
    });
    await ensureProjectExpanded(projectB.path);
    expect(await clickProjectFilesButton(projectB.path)).toBe(true);
    await browser.waitUntil(async () => (await connectHostRequests()) >= requestsBefore + 2, {
      timeout: 30_000,
      timeoutMsg: `${CASE_MARKER}: 查看 B 的文件没有走到连接阶段`,
    });
    await browser.pause(2_000);
    // Precondition: B joins A's in-flight connection, and sends no separate ConnectRemote.
    expect((await connectProbe()).calls).toBe(1);

    await browser.electron.execute(() => globalThis.__rpn18ConnectProbe?.release());
    // Old implementation: A first takes over the connection and binds A, B reports project.navigation-cancelled, and the file tree does not open.
    await waitForFileTreeRow(`${projectB.path}/${file}`, "最新查看的文件树没有打开", 60_000);
    await expectStaleFilesIgnored(projectB, file, await connectHostRequests());
    expect((await readRemoteTabSnapshot(projectA.identity)).workspaceIdentity).toBeNull();
    expect((await connectProbe()).calls).toBe(1);
    await saveArtifact("rpn-24b-latest-files-opened.png");
  });
});
