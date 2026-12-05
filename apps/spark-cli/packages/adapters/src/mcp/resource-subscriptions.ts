/**
 * MCP resource subscription registry (pure memory, no IO).
 * Key = (serverName, uri) -> subscriberKey registration; when one connection is shared by multiple sessions, the server gets only one subscription.
 * Successful registrations and per-call pending requests are counted separately; a cancel cannot delete an earlier success or another in-flight call's registration.
 * Actual server requests, reconnect replays, and logging all live in the adapter; here is only counting and snapshots.
 */
interface SubscriptionRegistration {
  committed: boolean;
  pending: number;
}

export class McpResourceSubscriptionRegistry {
  private readonly byServer = new Map<string, Map<string, Map<string, SubscriptionRegistration>>>();

  /** Registers this request before waiting for the connection; the completion callback can only settle itself, never resurrect a deleted registration.*/
  begin(
    serverName: string,
    uri: string,
    subscriberKey: string,
  ): {
    commit: () => void;
    release: () => boolean;
  } {
    const byUri =
      this.byServer.get(serverName) ?? new Map<string, Map<string, SubscriptionRegistration>>();
    this.byServer.set(serverName, byUri);
    const subscribers = byUri.get(uri) ?? new Map<string, SubscriptionRegistration>();
    const entry = subscribers.get(subscriberKey) ?? { committed: false, pending: 0 };
    entry.pending++;
    subscribers.set(subscriberKey, entry);
    byUri.set(uri, subscribers);
    let settled = false;
    const finish = (committed: boolean): boolean => {
      if (settled) return false;
      settled = true;
      if (subscribers.get(subscriberKey) !== entry) return false;
      entry.pending--;
      entry.committed ||= committed;
      if (entry.committed || entry.pending > 0) return false;
      return this.remove(serverName, uri, subscriberKey)?.last ?? false;
    };
    return {
      commit: () => {
        finish(true);
      },
      release: () => finish(false),
    };
  }

  /** Revokes one subscriber; returns null when it was never registered, otherwise whether it was the last one (the uri is then removed from the table).*/
  remove(serverName: string, uri: string, subscriberKey: string): { last: boolean } | null {
    const byUri = this.byServer.get(serverName);
    const subscribers = byUri?.get(uri);
    if (!byUri || !subscribers || !subscribers.delete(subscriberKey)) return null;
    if (subscribers.size > 0) return { last: false };
    byUri.delete(uri);
    return { last: true };
  }

  /** Cleans up by subscriberKey prefix (session close); returns the (server, uri) pairs that dropped to zero and need server unsubscription.*/
  removeByPrefix(subscriberKeyPrefix: string): Array<{ serverName: string; uri: string }> {
    const released: Array<{ serverName: string; uri: string }> = [];
    for (const [serverName, byUri] of this.byServer) {
      for (const [uri, subscribers] of byUri) {
        for (const key of subscribers.keys()) {
          if (key.startsWith(subscriberKeyPrefix)) subscribers.delete(key);
        }
        if (subscribers.size === 0) {
          byUri.delete(uri);
          released.push({ serverName, uri });
        }
      }
    }
    return released;
  }

  /** Subscribers of a given uri (attached to resources/updated notifications).*/
  subscribers(serverName: string, uri: string): string[] {
    return [...(this.byServer.get(serverName)?.get(uri)?.keys() ?? [])];
  }

  /** All deduped subscribers of a server (attached to resources/list_changed notifications).*/
  allSubscribers(serverName: string): string[] {
    const out = new Set<string>();
    for (const keys of this.byServer.get(serverName)?.values() ?? []) {
      for (const key of keys.keys()) out.add(key);
    }
    return [...out];
  }

  /** All uris a server registered (replayed after reconnect).*/
  uris(serverName: string): string[] {
    return [...(this.byServer.get(serverName)?.keys() ?? [])];
  }

  /** Snapshot (tests / diagnostics): serverName -> uri -> subscriber count.*/
  counts(): Record<string, Record<string, number>> {
    const out: Record<string, Record<string, number>> = {};
    for (const [serverName, byUri] of this.byServer) {
      out[serverName] = Object.fromEntries(
        [...byUri].map(([uri, subscribers]) => [uri, subscribers.size]),
      );
    }
    return out;
  }
}
