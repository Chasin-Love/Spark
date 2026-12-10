import { createConnection, createServer, type AddressInfo, type Socket } from "node:net";

/** An SSH TCP proxy that can stall new connections. The caller may update the target port; only later connections take the new address, existing connections keep their route. */
export async function createStallableTcpProxy(target: { host: string; port: number }) {
  const pending = new Map<
    Socket,
    { chunks: Buffer[]; capture: (chunk: Buffer) => void; cleanup: () => void }
  >();
  const live = new Set<Socket>();
  let mode: "forward" | "stall" | "reject" = "forward";
  let accepted = 0;
  const attach = (client: Socket, initial: readonly Buffer[] = []) => {
    // The downstream must be paused before establishing upstream; otherwise new data arriving after release, before the connect callback, is still discarded.
    client.pause();
    const upstream = createConnection({ host: target.host, port: target.port });
    live.add(client);
    live.add(upstream);
    const closeBoth = () => {
      client.destroy();
      upstream.destroy();
      live.delete(client);
      live.delete(upstream);
    };
    client.once("error", closeBoth);
    upstream.once("error", closeBoth);
    upstream.once("connect", () => {
      for (const chunk of initial) upstream.write(chunk);
      client.pipe(upstream).pipe(client);
    });
    client.once("close", closeBoth);
    upstream.once("close", closeBoth);
  };
  const server = createServer((client) => {
    accepted += 1;
    if (mode === "reject") {
      client.destroy();
      return;
    }
    if (mode === "stall") {
      const chunks: Buffer[] = [];
      const capture = (chunk: Buffer) => chunks.push(Buffer.from(chunk));
      const cleanup = () => {
        pending.delete(client);
        client.destroy();
      };
      pending.set(client, { chunks, capture, cleanup });
      // The SSH client has already sent its banner during the wait. The old resume() had no data consumer,
      // so it dropped the handshake bytes, making every release fail, which was then masked by the case's manual retry.
      client.on("data", capture);
      client.once("error", cleanup);
      client.once("close", cleanup);
      return;
    }
    attach(client);
  });
  await new Promise<void>((ok, bad) => {
    server.once("error", bad);
    server.listen(0, "127.0.0.1", () => ok());
  });
  return {
    port: (server.address() as AddressInfo).port,
    setStall(value: boolean) {
      mode = value ? "stall" : "forward";
    },
    setRejectNewConnections(value: boolean) {
      // When the container is down, do not try a released old port that another fixture may have reused; existing connections are still closed by the real remote.
      mode = value ? "reject" : "forward";
    },
    pendingCount: () =>
      [...pending.keys()].filter((client) => !client.destroyed && !client.readableEnded).length,
    pendingByteCount: () => [...pending.keys()].reduce((sum, socket) => sum + socket.bytesRead, 0),
    acceptedCount: () => accepted,
    release() {
      let count = 0;
      for (const [client, held] of pending) {
        client.pause();
        client.off("data", held.capture);
        client.off("error", held.cleanup);
        client.off("close", held.cleanup);
        pending.delete(client);
        if (client.destroyed || client.readableEnded) {
          client.destroy();
          continue;
        }
        attach(client, held.chunks);
        count += 1;
      }
      return count;
    },
    async close() {
      for (const client of pending.keys()) client.destroy();
      pending.clear();
      for (const socket of live) socket.destroy();
      await new Promise<void>((ok) => server.close(() => ok()));
    },
  };
}
