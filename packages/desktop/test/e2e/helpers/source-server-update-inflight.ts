import { BufferReader, BufferWriter, deserialize, serialize, VSBuffer } from "@spark/rpc";
import { ISourceServerManagementService } from "@spark/services";
import type { RemoteTarget } from "@spark/shared";

const OPERATION_LOGS_REQUEST = -8311;

interface UpdateInflightProbe {
  updatingSeen: boolean;
  connectResult?: unknown;
  responses: number[][];
  restore(): void;
}

declare global {
  interface Window {
    __updateInflightProbe?: UpdateInflightProbe;
  }
}

/**
 * When the real updating event arrives, start another connection to the same device via the platform connection entry (simulating an entry other than the wizard),
 * and read that device's operation log as soon as the connection returns, to judge whether the update log got replaced by this connection.
 */
export async function connectDuringNextSourceUpdate(input: {
  sourceServerId: string;
  profileId: string;
  target: RemoteTarget;
}): Promise<void> {
  const logsWriter = new BufferWriter();
  serialize(logsWriter, [
    100,
    OPERATION_LOGS_REQUEST,
    ISourceServerManagementService.channelName,
    "getRecentOperationLogs",
  ]);
  serialize(logsWriter, [input.profileId]);
  await browser.execute(
    (channel, sourceId, target, logsRequest) => {
      const original = MessagePort.prototype.postMessage;
      let port: MessagePort | undefined;
      const probe: UpdateInflightProbe = {
        updatingSeen: false,
        responses: [],
        restore() {
          MessagePort.prototype.postMessage = original;
          port?.removeEventListener("message", receive);
          delete window.__updateInflightProbe;
        },
      };
      function receive(this: MessagePort, event: MessageEvent) {
        if (!(event.data instanceof Uint8Array)) return;
        probe.responses.push(Array.from(event.data));
        const text = new TextDecoder().decode(event.data);
        if (probe.updatingSeen || !text.includes('"state":"updating"') || !text.includes(sourceId))
          return;
        probe.updatingSeen = true;
        const bridge = (
          window as unknown as {
            zcode: { connectRemote(target: unknown, requestId: string): Promise<unknown> };
          }
        ).zcode;
        void bridge.connectRemote(target, `e2e-update-inflight-${Date.now()}`).then(
          (result) => {
            probe.connectResult = result;
            original.call(this, Uint8Array.from(logsRequest));
          },
          (error: unknown) => {
            probe.connectResult = { thrown: String(error) };
          },
        );
      }
      MessagePort.prototype.postMessage = function (message: unknown, options?: unknown) {
        if (!port && message instanceof Uint8Array) {
          const text = new TextDecoder().decode(message);
          if (text.includes(channel) && text.includes("updateSource")) {
            port = this;
            this.addEventListener("message", receive);
          }
        }
        Reflect.apply(original, this, options === undefined ? [message] : [message, options]);
      };
      window.__updateInflightProbe = probe;
    },
    ISourceServerManagementService.channelName,
    input.sourceServerId,
    input.target,
    Array.from(logsWriter.buffer.buffer),
  );
}

export async function readUpdateInflightEvidence() {
  const probe = await browser.execute(() => {
    const probe = window.__updateInflightProbe;
    return probe
      ? {
          updatingSeen: probe.updatingSeen,
          connectResult: probe.connectResult,
          responses: probe.responses,
        }
      : null;
  });
  if (!probe) throw new Error("Missing update inflight probe");
  const frames = probe.responses.map((bytes) => {
    const reader = new BufferReader(VSBuffer.wrap(Uint8Array.from(bytes)));
    return { header: deserialize(reader) as [number, number], body: deserialize(reader) };
  });
  return {
    updatingSeen: probe.updatingSeen,
    connectResult: probe.connectResult as
      | { success?: boolean; reasonCode?: string; error?: string; thrown?: string }
      | undefined,
    operationLogs: frames.find(
      (frame) => frame.header[0] === 201 && frame.header[1] === OPERATION_LOGS_REQUEST,
    )?.body as
      | Array<{ operation: string; phase: string; level: string; message: string }>
      | undefined,
    states: frames
      .filter((frame) => frame.header[0] === 204 && frame.body?.state)
      .map((frame) => frame.body.state as { profileId: string; state: string; errorCode?: string }),
  };
}

export async function restoreUpdateInflightProbe(): Promise<void> {
  await browser.execute(() => window.__updateInflightProbe?.restore());
}

interface SourceManagementRpcProbe {
  ready: boolean;
  /** A controlled request that has been sent but not yet answered; the value is the response frame bytes. */
  results: Record<string, number[] | undefined>;
  /** The suspended confirmIdentityChange request frame; after release it is sent in the original order. */
  heldConfirm: number[][];
  holdConfirm: boolean;
  send(key: string, request: number[], prefixes: number[][]): void;
  release(): void;
  restore(): void;
}

declare global {
  interface Window {
    __sourceManagementRpc?: SourceManagementRpcProbe;
  }
}

let managementRequestId = -8500;

/**
 * Reuse the Window Host's source-server-management port to send controlled requests (simulating the settings page, an update prompt or another window),
 * and optionally suspend the wizard's confirmIdentityChange, creating a stable "identity confirmation in progress" window.
 */
export async function installSourceManagementRpc(): Promise<void> {
  await browser.execute((channel) => {
    if (window.__sourceManagementRpc) return;
    const original = MessagePort.prototype.postMessage;
    let port: MessagePort | undefined;
    const probe: SourceManagementRpcProbe = {
      ready: false,
      results: {},
      heldConfirm: [],
      holdConfirm: false,
      send(key, request, prefixes) {
        if (!port) throw new Error("source-server-management port unavailable");
        const target = port;
        probe.results[key] = undefined;
        const receive = (event: MessageEvent) => {
          if (!(event.data instanceof Uint8Array)) return;
          if (!prefixes.some((prefix) => prefix.every((byte, i) => event.data[i] === byte))) return;
          target.removeEventListener("message", receive);
          probe.results[key] = Array.from(event.data);
        };
        target.addEventListener("message", receive);
        original.call(target, Uint8Array.from(request));
      },
      release() {
        probe.holdConfirm = false;
        const frames = probe.heldConfirm.splice(0);
        if (port) for (const frame of frames) original.call(port, Uint8Array.from(frame));
      },
      restore() {
        probe.release();
        MessagePort.prototype.postMessage = original;
        delete window.__sourceManagementRpc;
      },
    };
    MessagePort.prototype.postMessage = function (message: unknown, options?: unknown) {
      if (message instanceof Uint8Array) {
        const text = new TextDecoder().decode(message);
        if (text.includes(channel)) {
          // The RPC port is provided by the platform callback's this; controlled requests must reuse the same port.
          // eslint-disable-next-line @typescript-eslint/no-this-alias
          port = this;
          probe.ready = true;
          if (probe.holdConfirm && text.includes("confirmIdentityChange")) {
            probe.heldConfirm.push(Array.from(message));
            return;
          }
        }
      }
      Reflect.apply(original, this, options === undefined ? [message] : [message, options]);
    };
    window.__sourceManagementRpc = probe;
  }, ISourceServerManagementService.channelName);
}

export async function waitForSourceManagementRpcReady(caseMarker: string): Promise<void> {
  await browser.waitUntil(
    () => browser.execute(() => Boolean(window.__sourceManagementRpc?.ready)),
    { timeout: 60_000, timeoutMsg: `${caseMarker}: 没有捕获 source-server-management 端口` },
  );
}

/** Send the request without waiting (the update may take minutes, so the WebDriver script timeout must not be held); returns the key for reading the result. */
export async function startSourceManagementCall(method: string, args: unknown[]): Promise<string> {
  const id = managementRequestId--;
  const writer = new BufferWriter();
  serialize(writer, [100, id, ISourceServerManagementService.channelName, method]);
  serialize(writer, args);
  const prefixes = [201, 202, 203].map((type) => {
    const prefix = new BufferWriter();
    serialize(prefix, [type, id]);
    return Array.from(prefix.buffer.buffer);
  });
  const key = String(id);
  await browser.execute(
    (requestKey, request, responsePrefixes) =>
      window.__sourceManagementRpc!.send(requestKey, request, responsePrefixes),
    key,
    Array.from(writer.buffer.buffer),
    prefixes,
  );
  return key;
}

type SourceManagementCallResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string; code?: string };

/** Read the controlled request's result: undefined while not returned; on failure ok=false with the error message and the error code passed through from Host. */
export async function readSourceManagementCall<T>(
  key: string,
): Promise<SourceManagementCallResult<T> | undefined> {
  const bytes = await browser.execute(
    (requestKey) => window.__sourceManagementRpc?.results[requestKey],
    key,
  );
  if (!bytes) return undefined;
  const reader = new BufferReader(VSBuffer.wrap(Uint8Array.from(bytes)));
  const header = deserialize(reader) as [number, number];
  const body = deserialize(reader);
  if (header[0] === 201) return { ok: true, value: body as T };
  return {
    ok: false,
    error: typeof body === "string" ? body : String(body?.message ?? body),
    ...(typeof body?.code === "string" ? { code: body.code } : {}),
  };
}

export async function callSourceManagement<T>(method: string, args: unknown[] = []): Promise<T> {
  const key = await startSourceManagementCall(method, args);
  const deadline = Date.now() + 30_000;
  for (;;) {
    const result = await readSourceManagementCall<T>(key);
    if (result) {
      if (!result.ok) throw new Error(result.error);
      return result.value;
    }
    if (Date.now() > deadline) throw new Error(`source-server-management.${method} 没有返回`);
    await browser.pause(200);
  }
}

export async function holdConfirmIdentityChange(): Promise<void> {
  await browser.execute(() => {
    window.__sourceManagementRpc!.holdConfirm = true;
  });
}

export async function readHeldConfirmIdentityChangeCount(): Promise<number> {
  return browser.execute(() => window.__sourceManagementRpc?.heldConfirm.length ?? 0);
}

export async function releaseConfirmIdentityChange(): Promise<void> {
  await browser.execute(() => window.__sourceManagementRpc?.release());
}

export async function restoreSourceManagementRpc(): Promise<void> {
  await browser.execute(() => window.__sourceManagementRpc?.restore());
}
