// Two caller kinds (docs/plugins/extension-host.md §17.2): App contexts split into session (model tools, has a root session) and
// client (trusted non-session clients, e.g. extensions). client has no root session: reads and waits authorize as usual, just no self_wait check.
// session-type behavior is unchanged: self_wait and duplicate operations are still rejected before the access port.
import { describe, expect, it } from "vitest";
import { createAppSessionControl } from "#session-control/application/app/index";
import { createOperationFeed, createTestPorts } from "#session-control/testing/index";
import {
  type AppClientTrustedContext,
  type AppScope,
  type AppSessionRef,
} from "#session-control/contract";

const appRoot: AppSessionRef = {
  kind: "app",
  workspacePath: "/workspace",
  sourceServerId: "source-a",
  sessionId: "sess_root",
};
const host: AppScope = { kind: "app", scope: "host", sourceServerId: "source-a" };

function fixture() {
  const ports = createTestPorts("app", appRoot);
  // Same shape as production bindClient: this Host's host scope, no root session.
  const client: AppClientTrustedContext = {
    caller: "client",
    callerId: "source-a:client:extension:demo@inline",
    allowedScopes: [host],
    discoveryScopes: [host],
  };
  ports.app.observations.open = async (_ctx, operation) =>
    createOperationFeed({ operation, epoch: "e", revision: 0, status: "completed" });
  return { ports, client, session: ports.context, control: createAppSessionControl(ports.app) };
}

describe("App caller kinds", () => {
  it("lets a client caller list projects and sessions in its discovery scope", async () => {
    const { control, client, ports } = fixture();
    await expect(control.listProjects(client, {})).resolves.toMatchObject({
      searchScope: { scopes: [host] },
    });
    await expect(control.listSessions(client, {})).resolves.toMatchObject({
      searchScope: { scopes: [host] },
    });
    const owners = ports.calls.filter((call) => call.method !== "authorize");
    expect(owners.map((call) => call.method)).toEqual(["listProjects", "listSessions"]);
    // The owner still receives the original trusted context: the client discriminant is present, no fabricated root session.
    for (const call of owners) {
      expect(call.ctx).toMatchObject({ caller: "client" });
      expect(call.ctx).not.toHaveProperty("rootSession");
    }
  });

  it("lets a client caller read a session by id through the normal authorization", async () => {
    const { control, client, ports } = fixture();
    await expect(
      control.readSession(client, { sessionId: "sess_target", view: "messages" }),
    ).resolves.toMatchObject({ view: "messages", session: { sessionId: "sess_target" } });
    expect(ports.calls.map((call) => call.method)).toEqual([
      "resolveSession",
      "authorize",
      "readSession",
    ]);
  });

  it("still rejects a client target outside its scope", async () => {
    const { control, client, ports } = fixture();
    await expect(
      control.readSession(client, {
        session: { ...appRoot, sessionId: "sess_other", sourceServerId: "source-b" },
        view: "summary",
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(ports.calls).toEqual([]);
  });

  it("does not apply self_wait to a client caller, which has no root session", async () => {
    const { control, client } = fixture();
    await expect(
      control.waitSessions(client, {
        operations: [{ sessionId: "sess_root", commandId: "c" }],
        mode: "all",
        timeoutMs: 0,
      }),
    ).resolves.toMatchObject({ status: "completed" });
  });

  it("keeps rejecting self_wait for the session caller", async () => {
    const { control, session, ports } = fixture();
    await expect(
      control.waitSessions(session, {
        operations: [{ sessionId: "sess_root", commandId: "c" }],
        mode: "all",
        timeoutMs: 0,
      }),
    ).rejects.toMatchObject({ code: "self_wait" });
    // Only the one query that resolves sessionId into a full reference, without authorization or observation.
    expect(ports.calls.map((call) => call.method)).toEqual(["resolveSession"]);
  });

  it("treats a session context without the caller field as a session caller", async () => {
    const { control, session } = fixture();
    expect(session).not.toHaveProperty("caller");
    await expect(
      control.waitSessions(
        { ...session, caller: "session" },
        { operations: [{ session: session.rootSession, commandId: "c" }], mode: "all" },
      ),
    ).rejects.toMatchObject({ code: "self_wait" });
  });

  it("rejects duplicate operations for both caller kinds before observation", async () => {
    const { control, client, session, ports } = fixture();
    const operation = { session: { ...appRoot, sessionId: "sess_target" }, commandId: "c" };
    for (const ctx of [client, session]) {
      await expect(
        control.waitSessions(ctx, { operations: [operation, operation], mode: "any" }),
      ).rejects.toMatchObject({ code: "invalid_input" });
    }
    expect(ports.calls).toEqual([]);
  });
});
