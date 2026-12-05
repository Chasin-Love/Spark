import {
  networkCaptureBatchSchema,
  zcodeProtocolMethods,
  zcodeProtocolNotifications,
  type NetworkCaptureBatch,
} from "@spark/shared";
import type { IDisposable } from "@spark/rpc";
import type { ZCodeProtocolClient } from "#src/spark-agent/zcodeProtocolClient.js";

/** Registered only at the local child-process spawn point; remote RPC/phone attachment neither registers nor passes through start/stop. */
export class LocalRuntimeNetworkCapture {
  private readonly clients = new Map<
    ZCodeProtocolClient,
    { pid: number; subscription?: IDisposable }
  >();
  private captureId: string | null = null;
  private sink?: (batch: NetworkCaptureBatch) => void;

  register(client: ZCodeProtocolClient, pid: number): () => void {
    this.clients.set(client, { pid });
    if (this.captureId) this.configure(client);
    return () => {
      this.clients.get(client)?.subscription?.dispose();
      this.clients.delete(client);
    };
  }

  setCaptureId(captureId: string | null, sink?: (batch: NetworkCaptureBatch) => void): void {
    this.captureId = captureId;
    this.sink = sink;
    for (const client of this.clients.keys()) this.configure(client);
  }

  private configure(client: ZCodeProtocolClient): void {
    const entry = this.clients.get(client)!;
    entry.subscription?.dispose();
    entry.subscription = undefined;
    if (client.isDisposed) {
      this.clients.delete(client);
      return;
    }
    if (this.captureId) {
      entry.subscription = client.onNotification((message) => {
        if (message.method !== zcodeProtocolNotifications.processNetworkRequests) return;
        const result = networkCaptureBatchSchema.safeParse(message.params);
        if (!result.success || result.data.captureId !== this.captureId) return;
        // PID/role come from the local spawn registration, and a peer's self-reported identity cannot be adopted.
        this.sink?.({
          ...result.data,
          records: result.data.records.map((record) => ({
            ...record,
            pid: entry.pid,
            processType: "cli",
          })),
        });
      });
    }
    void client
      .notify(zcodeProtocolMethods.processNetworkCapture, { captureId: this.captureId })
      .catch(() => {
        /* An already exited process needs no retry or restart*/
      });
  }
}

export const localRuntimeNetworkCapture = new LocalRuntimeNetworkCapture();
