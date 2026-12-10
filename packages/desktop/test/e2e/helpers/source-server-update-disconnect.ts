import { BufferReader, BufferWriter, deserialize, serialize, VSBuffer } from "@spark/rpc";
import { ISourceServerManagementService, type UpdateConnectionProfileInput } from "@spark/services";

const DISCONNECT_REQUEST = -8301;
const UPDATE_REQUEST = -8302;
const SAVE_PROFILE_REQUEST = -8303;
interface UpdateDisconnectProbe {
  sent: boolean;
  requests: number[][];
  responses: number[][];
  restore(): void;
}

function decodeFrame(bytes: number[]) {
  const reader = new BufferReader(VSBuffer.wrap(Uint8Array.from(bytes)));
  return { header: deserialize(reader) as [number, number], body: deserialize(reader) };
}

interface UpdateDisconnectEvidence {
  sent: boolean;
  savedProfile?: ReturnType<typeof decodeFrame>;
  update?: ReturnType<typeof decodeFrame>;
  cancellation?: ReturnType<typeof decodeFrame>;
  states: Array<Record<string, unknown>>;
}

let evidence: UpdateDisconnectEvidence = { sent: false, states: [] };
declare global {
  interface Window {
    __updateDisconnectProbe?: UpdateDisconnectProbe;
  }
}

/** The update UI disables same-card buttons; submit the concurrent RPC when the real updating event arrives, covering the disconnected final state Host must honor. */
export async function disconnectDuringNextSourceUpdate(sourceServerId: string): Promise<void> {
  await observeUpdateCancellation(sourceServerId, "disconnectSource", sourceServerId);
}

/** Two real SSH routes are established; update B via the same Host RPC, and delete B when A's physical connection fails. */
export async function updateAndRemoveNonCurrentProfile(
  sourceServerId: string,
  ownerProfileId: string,
  profile: UpdateConnectionProfileInput,
): Promise<void> {
  await observeUpdateCancellation(
    sourceServerId,
    "removeProfile",
    profile.profileId,
    ownerProfileId,
    profile,
  );
}

async function observeUpdateCancellation(
  sourceServerId: string,
  command: "disconnectSource" | "removeProfile",
  removedId: string,
  ownerProfileId?: string,
  profile?: UpdateConnectionProfileInput,
): Promise<void> {
  evidence = { sent: false, states: [] };
  const writer = new BufferWriter();
  serialize(writer, [100, DISCONNECT_REQUEST, ISourceServerManagementService.channelName, command]);
  serialize(writer, [removedId]);
  const updateWriter = new BufferWriter();
  serialize(updateWriter, [
    100,
    UPDATE_REQUEST,
    ISourceServerManagementService.channelName,
    "updateSource",
  ]);
  serialize(updateWriter, [{ profileId: removedId }]);
  // A route reusing an already-online Source may not have an independently saved password; prepare a silently updatable B route via the official settings command.
  const profileWriter = new BufferWriter();
  serialize(profileWriter, [
    100,
    SAVE_PROFILE_REQUEST,
    ISourceServerManagementService.channelName,
    "updateProfile",
  ]);
  serialize(profileWriter, [profile]);
  const savedHeader = new BufferWriter();
  serialize(savedHeader, [201, SAVE_PROFILE_REQUEST]);
  await browser.execute(
    (
      channel,
      sourceId,
      disconnectRequest,
      ownerId,
      updateRequest,
      saveProfileRequest,
      savedPrefix,
    ) => {
      const original = MessagePort.prototype.postMessage;
      let removeListener: (() => void) | undefined;
      const probe: UpdateDisconnectProbe = {
        sent: false,
        requests: [],
        responses: [],
        restore() {
          MessagePort.prototype.postMessage = original;
          removeListener?.();
          delete window.__updateDisconnectProbe;
        },
      };
      function receive(this: MessagePort, event: MessageEvent) {
        if (!(event.data instanceof Uint8Array)) return;
        probe.responses.push(Array.from(event.data));
        if (
          saveProfileRequest.length &&
          savedPrefix.every((byte, index) => event.data[index] === byte)
        )
          original.call(this, Uint8Array.from(updateRequest));
        const text = new TextDecoder().decode(event.data);
        if (
          !probe.sent &&
          text.includes('"state":"updating"') &&
          text.includes(sourceId) &&
          (!ownerId || (text.includes('"state":{') && text.includes(`"profileId":"${ownerId}"`)))
        ) {
          probe.sent = true;
          original.call(this, Uint8Array.from(disconnectRequest));
        }
      }
      MessagePort.prototype.postMessage = function (message: unknown, options?: unknown) {
        let startUpdate = false;
        if (message instanceof Uint8Array) {
          const text = new TextDecoder().decode(message);
          if (!ownerId && removeListener && text.includes(channel) && text.includes("updateSource"))
            throw new Error("Unexpected second update request");
          if (
            text.includes(channel) &&
            text.includes(ownerId ? "getSnapshot" : "updateSource") &&
            !removeListener
          ) {
            removeListener = () => this.removeEventListener("message", receive);
            probe.requests.push(ownerId ? updateRequest : Array.from(message));
            this.addEventListener("message", receive);
            startUpdate = Boolean(ownerId);
          }
        }
        Reflect.apply(original, this, options === undefined ? [message] : [message, options]);
        if (startUpdate)
          original.call(
            this,
            Uint8Array.from(saveProfileRequest.length ? saveProfileRequest : updateRequest),
          );
      };
      window.__updateDisconnectProbe = probe;
    },
    ISourceServerManagementService.channelName,
    sourceServerId,
    Array.from(writer.buffer.buffer),
    ownerProfileId,
    Array.from(updateWriter.buffer.buffer),
    profile ? Array.from(profileWriter.buffer.buffer) : [],
    Array.from(savedHeader.buffer.buffer),
  );
}

export async function readUpdateDisconnectEvidence() {
  const probe = await browser.execute(() => {
    const probe = window.__updateDisconnectProbe;
    return probe
      ? { sent: probe.sent, requests: probe.requests, responses: probe.responses.splice(0) }
      : null;
  });
  if (!probe) throw new Error("Missing update disconnect probe");
  const updateId = probe.requests[0] ? decodeFrame(probe.requests[0]).header[1] : undefined;
  // Replaying all history frames would exhaust the WDIO worker heap during long recovery waits; each original frame is read only once, and the accumulated ones are kept as assertion evidence.
  evidence.sent ||= probe.sent;
  for (const bytes of probe.responses) {
    const frame = decodeFrame(bytes);
    if (frame.header[1] === SAVE_PROFILE_REQUEST) evidence.savedProfile ??= frame;
    if (frame.header[1] === updateId && [201, 202, 203].includes(frame.header[0]))
      evidence.update ??= frame;
    if (frame.header[1] === DISCONNECT_REQUEST) evidence.cancellation ??= frame;
    if (frame.header[0] === 204 && frame.body?.state) evidence.states.push(frame.body.state);
  }
  return { ...evidence, states: [...evidence.states] };
}

export async function restoreUpdateDisconnectProbe(): Promise<void> {
  try {
    await browser.execute(() => window.__updateDisconnectProbe?.restore());
  } finally {
    evidence = { sent: false, states: [] };
  }
}
