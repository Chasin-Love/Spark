import type {
  IProjectService,
  IRemoteProjectService,
  ProjectSidebarProps,
} from "@/project-sidebar/contract.js";

/**
 * The in-flight connection of the same device with no directory specified. The Host reuses this kind of connect as one logical session per device,
 * and the Renderer must also merge by hostId, so that all waiters share the same result and release responsibility.
 */
interface HostConnectionFlight {
  readonly sessionId: Promise<string>;
  waiters: number;
  claimed: boolean;
}

const hostConnectionFlights = new Map<string, HostConnectionFlight>();

function joinHostConnectionFlight(
  hostId: string,
  connect: () => Promise<string>,
): HostConnectionFlight {
  const current = hostConnectionFlights.get(hostId);
  if (current) {
    current.waiters += 1;
    return current;
  }
  const flight: HostConnectionFlight = { sessionId: connect(), waiters: 1, claimed: false };
  hostConnectionFlights.set(hostId, flight);
  return flight;
}

/** Exit without taking over; returning true means this is the last waiter and nobody took over, so this connection must be released. */
function leaveHostConnectionFlight(hostId: string, flight: HostConnectionFlight): boolean {
  flight.waiters -= 1;
  if (flight.waiters > 0 || flight.claimed) return false;
  if (hostConnectionFlights.get(hostId) === flight) hostConnectionFlights.delete(hostId);
  return true;
}

/** Starting to bind a directory takes over the connection; waiters resumed afterwards cannot rebind the same session to another directory. */
function claimHostConnectionFlight(hostId: string, flight: HostConnectionFlight): void {
  if (flight.claimed) throw new Error("project.navigation-cancelled");
  flight.claimed = true;
  flight.waiters -= 1;
  if (hostConnectionFlights.get(hostId) === flight) hostConnectionFlights.delete(hostId);
}

/** The connection instance belongs to the Host; here only a logical attachment is requested/bound, and another device's scope is not reused by path. */
export async function attachRemoteProjectWorkspace(input: {
  hostId: string;
  workspacePath: string;
  workspaceIdentity: string;
  expectedMembershipId?: string;
  projectId?: string | null;
  projectService?: Pick<IProjectService, "readProjects">;
  remoteService: IRemoteProjectService;
  isCurrent?(): boolean;
  findSession(identity: string): { sessionId: string } | undefined;
  /** Waits for the in-flight project reconnect of that directory or the recoverable Source disconnect to end; returns immediately when none is in flight. */
  waitForPendingConnection?(workspaceKey: string): Promise<void>;
  connect: ProjectSidebarProps["onConnectRemote"];
  bind(
    sessionId: string,
    path: string,
    isCurrent?: () => boolean | Promise<boolean>,
  ): Promise<void>;
  cancel: ProjectSidebarProps["onCancelRemoteProject"];
}): Promise<string> {
  const assertCurrent = () => {
    if (input.isCurrent?.() === false) throw new Error("project.navigation-cancelled");
  };
  // Bug cause: while a project reconnect or Source recovery was in flight the tab had no usable owner yet, and navigation used to connect the device immediately and create another connection,
  // racing the reconnect to write the tab (ZCT-2117174788253970432), and during recovery it would also enlarge the recovery flight ahead of time. Now it first waits for the in-flight connection
  // to end, then reuses or creates one by the owner at that time; connectHost may bring the device online and trigger a project reconnect, so wait once more before creating.
  const settle = async () => {
    await input.waitForPendingConnection?.(input.workspaceIdentity);
    assertCurrent();
  };
  await settle();
  const host = await input.remoteService.connectHost(input.hostId);
  assertCurrent();
  const target = host.target;
  if (host.id !== input.hostId || !target) throw new Error("project.host-identity-changed");
  if (input.expectedMembershipId && host.membershipId !== input.expectedMembershipId)
    throw new Error("remote-project.host-removed");
  const validateMembership = async () => {
    if (input.expectedMembershipId) {
      const directory = await input.remoteService.readDirectory();
      if (
        !directory.hosts.some(
          (item) => item.id === input.hostId && item.membershipId === input.expectedMembershipId,
        )
      )
        throw new Error("remote-project.host-removed");
    }
    if (input.projectService && input.projectId) {
      const projects = await input.projectService.readProjects({ hostId: input.hostId });
      if (
        !projects.some(
          (project) =>
            project.id === input.projectId &&
            project.hostId === input.hostId &&
            !project.deleted &&
            project.roots.length === 1 &&
            project.roots[0]?.rootPath === input.workspacePath,
        )
      )
        throw new Error("project.not-found");
    }
    assertCurrent();
    return true;
  };
  // Both connecting and binding wait on the remote; claim runs before the directory binding and marks that this navigation took over the connection.
  const bindWorkspace = async (sessionId: string, claim?: () => void) => {
    assertCurrent();
    // When a Host is removed and added again during the connection wait, the original request must not commit navigation under the new member's identity.
    const guard =
      input.expectedMembershipId || input.projectService ? validateMembership : input.isCurrent;
    if (guard === validateMembership) await validateMembership();
    claim?.();
    if (guard) await input.bind(sessionId, input.workspacePath, guard);
    else await input.bind(sessionId, input.workspacePath);
    // Bug cause: when bind finds the directory already has a tab owner (such as a tab reconnect concurrent with navigation) it reuses it and reclaims this connection,
    // the old check required the owner to be this session, misreporting a successful reuse as workspace-identity-mismatch and discarding the navigation.
    // Now it requires only that the directory identity has landed on some session (an error is still reported when the Host binds to another identity), and returns that session.
    const bound = input.findSession(input.workspaceIdentity);
    if (!bound) throw new Error("project.workspace-identity-mismatch");
    return bound.sessionId;
  };

  // When the directory already has a session, only reuse it; a failure must also not cancel a connection reused by other projects.
  await settle();
  const existing = input.findSession(input.workspaceIdentity);
  if (existing) return await bindWorkspace(existing.sessionId);

  // Bug cause: first-connect Provisioning can take over ten seconds, and clicking again meanwhile sends another connect, which the Host joins to the same
  // session. The old logic treated every connect result as "created this time", so a superseded old click released the connection right after it succeeded late,
  // and the latest click then failed. Now in-flight connections are merged by device: a superseded waiter only exits, and the taker-over or the last waiter releases.
  const flight = joinHostConnectionFlight(input.hostId, () => input.connect(target));
  let sessionId: string;
  try {
    sessionId = await flight.sessionId;
  } catch (error) {
    leaveHostConnectionFlight(input.hostId, flight);
    throw error;
  }
  let claimed = false;
  try {
    return await bindWorkspace(sessionId, () => {
      claimHostConnectionFlight(input.hostId, flight);
      claimed = true;
    });
  } catch (error) {
    if (claimed || leaveHostConnectionFlight(input.hostId, flight)) await input.cancel(sessionId);
    throw error;
  }
}
