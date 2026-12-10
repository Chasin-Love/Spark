import { BufferReader, BufferWriter, deserialize, serialize, VSBuffer } from "@spark/rpc";
import { ISourceServerManagementService } from "@spark/services";

interface SnapshotFault {
  requests: number[][];
  updateCalls: number;
  reject(index: number, response: number[]): void;
  resume(): void;
  restore(): void;
}

declare global {
  interface Window {
    __sourceSnapshotFault?: SnapshotFault;
  }
}

/** Suspend no-argument snapshot reads while the wizard is open; subscription initialization and real SSH/update requests stay untouched. */
export async function holdWizardSourceSnapshot(): Promise<void> {
  await browser.execute((channelName) => {
    const original = MessagePort.prototype.postMessage;
    const held = new Map<number, { port: MessagePort; data: Uint8Array }>();
    let intercepting = true;
    const fault: SnapshotFault = {
      requests: [],
      updateCalls: 0,
      reject(index, response) {
        const request = held.get(index);
        if (!request) throw new Error("Missing held Source snapshot request");
        held.delete(index);
        request.port.dispatchEvent(
          new MessageEvent("message", { data: Uint8Array.from(response) }),
        );
      },
      resume() {
        intercepting = false;
        for (const request of held.values()) original.call(request.port, request.data);
        held.clear();
      },
      restore() {
        MessagePort.prototype.postMessage = original;
        fault.resume();
        delete window.__sourceSnapshotFault;
      },
    };
    MessagePort.prototype.postMessage = function (message: unknown, options?: unknown) {
      if (message instanceof Uint8Array) {
        const text = new TextDecoder().decode(message);
        if (text.includes(channelName)) {
          if (text.includes("updateSource")) fault.updateCalls += 1;
          if (
            intercepting &&
            text.includes("getSnapshot") &&
            !text.includes("refreshMigrationCounts") &&
            document.querySelector('[data-testid="ssh-dialog"]')
          ) {
            held.set(fault.requests.length, { port: this, data: message.slice() });
            fault.requests.push(Array.from(message));
            return;
          }
        }
      }
      Reflect.apply(original, this, options === undefined ? [message] : [message, options]);
    };
    window.__sourceSnapshotFault = fault;
  }, ISourceServerManagementService.channelName);
}

export async function rejectWizardSourceSnapshot(message: string): Promise<number> {
  let rejected = 0;
  // Multiple background consumers read the same service at the same time; rejecting only the first read may hit a background projection and miss the wizard.
  // Keep this brief read fault going until the wizard confirms failure, then restore the service, avoiding guessing ownership from call counts.
  await browser.waitUntil(
    async () => {
      const requests = await browser.execute(() => window.__sourceSnapshotFault!.requests);
      while (rejected < requests.length) {
        const reader = new BufferReader(VSBuffer.wrap(Uint8Array.from(requests[rejected]!)));
        const header = deserialize(reader);
        expect(header).toEqual([
          100,
          expect.any(Number),
          ISourceServerManagementService.channelName,
          "getSnapshot",
        ]);
        expect(deserialize(reader)).toEqual([]);
        const writer = new BufferWriter();
        // The Channel RPC PromiseError response; reuse the production serializer so the fault does not become an unresponsive timeout.
        serialize(writer, [202, header[1]]);
        serialize(writer, { name: "Error", message });
        await browser.execute(
          (index, response) => window.__sourceSnapshotFault!.reject(index, response),
          rejected++,
          Array.from(writer.buffer.buffer),
        );
      }
      return browser.execute((expected) => {
        const error = document.querySelector('[data-testid="ssh-error"]');
        return error?.querySelector("pre")?.textContent === expected;
      }, message);
    },
    { timeout: 30_000, timeoutMsg: "快照读取故障没有进入向导失败状态" },
  );
  await browser.execute(() => window.__sourceSnapshotFault!.resume());
  return rejected;
}

export function readSnapshotFaultUpdateCalls(): Promise<number> {
  return browser.execute(() => window.__sourceSnapshotFault?.updateCalls ?? 0);
}

export async function restoreSnapshotFault(): Promise<void> {
  await browser.execute(() => window.__sourceSnapshotFault?.restore());
}
