import { readFile } from "node:fs/promises";
import { Emitter, type Event } from "@spark/rpc";
import { atomicWritePrivateTextFile, backupCorruptFile } from "@spark/shared/node";
import {
  extensionActivationHoldSchema,
  extensionGrantSchema,
  grantsCover,
  grantsCoverAll,
  EXTENSION_SESSION_CONSENT_REVISION,
  isSessionGrant,
  needsSessionReconsent,
  normalizeGrants,
  type ExtensionActivationHold,
  type ExtensionGrant,
  type ExtensionGrantState,
  type ExtensionGrantsSnapshot,
  type ExtensionStaticTable,
  type StaticPlugin,
} from "@spark/shared/extension-host";
import { z } from "zod";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";

// Grant records (docs/plugins/extension-host.md section 17.7): the only owner is this service, in the file
// `~/.spark/v2/extensions/grants.json`. With no record, deny. Uninstall deletes the record; disabling does not.
//
//   grants.json (records) combined with the static table (tiers and version declared by the manifest) --> effective tiers + the whole authorization state (with rev)
//
// On a plugin update (static table re-read), recompute from the manifest: the declaration does not exceed the record -> no more asking, silently record the new version; the declaration grows -> back to pending authorization
// (session capabilities report not-granted), the record is kept, waiting for user confirmation; the declaration shrinks -> the record is narrowed automatically.
// A record's consentRevision lower than the current value with a declaration covering sessions.write -> also back to pending authorization (section 17.12, the meaning of the session tier became wider).
// The effective tiers are computed only as 'record combined with the latest static table', and no second copy is maintained.

const GRANTS_FILE_VERSION = 1;

const grantRecordSchema = z.object({
  grants: z.array(extensionGrantSchema),
  consentedVersion: z.string().optional(),
  consentedAt: z.number().int().nonnegative(),
  /** The version of the session tier's meaning at consent time (section 17.12); old files lack this field and are treated as 1. */
  consentRevision: z.number().int().positive().optional(),
  /** The 'system notifications' switch on the detail page is off (section 18.1 H8); without this field it is treated as on, and old files are read as usual. */
  notificationsOff: z.literal(true).optional(),
});
type GrantRecord = z.infer<typeof grantRecordSchema>;

/** Confirmation after installing from the plugin store and before activation (section 17.7, P3b): pending waits for the user to confirm, declined means the user chose not to activate. */
const activationRecordSchema = z.object({
  state: extensionActivationHoldSchema,
  version: z.string().optional(),
  at: z.number().int().nonnegative(),
});
type ActivationRecord = z.infer<typeof activationRecordSchema>;

const grantsFileSchema = z.object({
  version: z.literal(GRANTS_FILE_VERSION),
  plugins: z.record(z.string(), grantRecordSchema),
  // Optional key (P3b): old files lack it and are read as usual.
  activations: z.record(z.string(), activationRecordSchema).optional(),
});

export interface GrantsStoreDeps {
  filePath: string;
  logger: Pick<ServiceLogger, "info" | "warn">;
  now?: () => number;
}

export interface GrantsStore {
  /** Resolves after grants.json is read (when it cannot be read, it is treated as no records and does not reject). */
  readonly ready: Promise<void>;
  /** A change of the whole authorization state (rev increments). */
  readonly onDidChange: Event<ExtensionGrantsSnapshot>;
  snapshot(): ExtensionGrantsSnapshot;
  /** Whether a permission covering the tier is currently granted (record combined with the latest static table). */
  covers(pluginId: string, grant: ExtensionGrant): boolean;
  /**
   * Called after the static table is re-read: narrow the records by the manifest and silently record the new version. Returns the plugins whose effective tiers shrank (the caller aborts their in-flight calls).
   */
  reconcile(table: ExtensionStaticTable): string[];
  /**
   * The user confirms authorization: grants must equal the tiers currently declared by the manifest. After writing the file call afterCommit (write the audit), then publish the new state.
   * Returns the granted tiers.
   */
  grant(
    pluginId: string,
    grants: readonly ExtensionGrant[],
    afterCommit?: (tiers: ExtensionGrant[]) => Promise<void>,
  ): Promise<ExtensionGrant[]>;
  /** Revoke and delete the record (uninstall also goes through here), in the same order as grant. Returns the revoked tiers; empty when there is no record. */
  revoke(
    pluginId: string,
    afterCommit?: (tiers: ExtensionGrant[]) => Promise<void>,
  ): Promise<ExtensionGrant[]>;
  /**
   * The detail page 'system notifications' switch (section 18.1 H8): changeable only while the notifications tier is effective. Same order as grant (write file -> afterCommit -> publish).
   * Returns whether it changed (false when the value did not change, and the file is not written).
   */
  setNotificationsEnabled(
    pluginId: string,
    enabled: boolean,
    afterCommit?: () => Promise<void>,
  ): Promise<boolean>;
  /** Plugins holding effective session permission (for enable confirmation, looking only at the session tier), excluding exclude. */
  holders(exclude?: string): Array<{ pluginId: string; name: string; granted: ExtensionGrant[] }>;
  /** Whether the plugin is waiting for activation confirmation (pending) or the user chose not to activate (declined). */
  activationHold(pluginId: string): ExtensionActivationHold | undefined;
  /** After a store install, do not activate yet (section 17.7): record it as pending and write the file. */
  holdActivation(pluginId: string, version: string | undefined): Promise<void>;
  /** The user's decision: allow deletes the record (activate), otherwise record declined. Returns false when there is no pending record. */
  decideActivation(pluginId: string, allow: boolean): Promise<boolean>;
  /** Delete the record (re-enable on the settings page, uninstall). Returns false when there is no record. */
  clearActivation(pluginId: string): Promise<boolean>;
  dispose(): void;
}

function okExtension(plugin: StaticPlugin | undefined) {
  return plugin?.extension?.state === "ok" ? plugin.extension : null;
}

export function createGrantsStore(deps: GrantsStoreDeps): GrantsStore {
  const now = deps.now ?? Date.now;
  const records = new Map<string, GrantRecord>();
  const activations = new Map<string, ActivationRecord>();
  const plugins = new Map<string, StaticPlugin>();
  const changes = new Emitter<ExtensionGrantsSnapshot>();
  let current: ExtensionGrantsSnapshot = { rev: 0, plugins: [] };
  let currentKey = "[]";
  let writeChain: Promise<void> = Promise.resolve();
  let disposed = false;

  /** The state of one plugin; a plugin with neither a declared tier nor a record does not appear in the authorization state. */
  const stateOf = (pluginId: string): ExtensionGrantState | null => {
    const plugin = plugins.get(pluginId);
    const record = records.get(pluginId);
    const extension = okExtension(plugin);
    const declared = extension?.grants ?? [];
    if (!extension || declared.length === 0) {
      // The plugin is disabled (not in the static table) or the extension cannot run: the record is kept, and is given only for UI display and revocation.
      if (!record) return null;
      return {
        pluginId,
        name: plugin?.name ?? pluginId,
        declared: [],
        granted: [],
        recorded: normalizeGrants(record.grants),
        status: "inactive",
        ...(record.consentedVersion ? { consentedVersion: record.consentedVersion } : {}),
        consentedAt: record.consentedAt,
      };
    }
    const granted = Boolean(
      record &&
      grantsCoverAll(record.grants, declared) &&
      !needsSessionReconsent(declared, record.consentRevision),
    );
    return {
      pluginId,
      name: plugin!.name,
      declared: [...declared],
      granted: granted ? [...declared] : [],
      recorded: record ? normalizeGrants(record.grants) : [],
      status: granted ? "granted" : "needs-consent",
      ...(record?.consentedVersion ? { consentedVersion: record.consentedVersion } : {}),
      ...(record ? { consentedAt: record.consentedAt } : {}),
      ...(granted && declared.includes("notifications")
        ? { notificationsEnabled: !record?.notificationsOff }
        : {}),
    };
  };

  const effective = (pluginId: string): ExtensionGrant[] => stateOf(pluginId)?.granted ?? [];

  /** Recompute the whole authorization state; increment rev and notify only when the content changed. */
  const publish = () => {
    const ids = [...new Set([...plugins.keys(), ...records.keys()])].sort();
    const next = ids.flatMap((id) => {
      const state = stateOf(id);
      return state ? [state] : [];
    });
    const key = JSON.stringify(next);
    if (key === currentKey) return;
    currentKey = key;
    current = { rev: current.rev + 1, plugins: next };
    changes.fire(current);
  };

  /** Serialized writes: the later write is queued after the earlier one, so the file is always the latest record. A failure only warns, and the in-memory record remains the only source of truth. */
  const persist = () => {
    const content = JSON.stringify(
      {
        version: GRANTS_FILE_VERSION,
        plugins: Object.fromEntries(records),
        ...(activations.size > 0 ? { activations: Object.fromEntries(activations) } : {}),
      },
      null,
      2,
    );
    const run = writeChain.then(() => atomicWritePrivateTextFile(deps.filePath, `${content}\n`));
    writeChain = run.catch((error: unknown) => {
      deps.logger.warn(undefined, "write extension grants failed", {
        code: (error as { code?: unknown } | null)?.code,
      });
    });
    return run;
  };

  /**
   * The commit order of user authorization or revocation: write file -> afterCommit (audit row) -> publish the new state.
   * Root cause of the bug (PLM-EXT-P3A runtime log): previously publish came first and the audit was written afterwards, so the Renderer on receiving the new rev immediately re-read 'recent actions',
   * and the read came before the audit row was written, so the revoke row was not visible. Changed to publish after the audit is written, so what is read when rev changes always includes this operation.
   * When writing the file fails, restore the in-memory record and throw, without publishing: the authorization state stays consistent with the file.
   */
  const commit = async (
    pluginId: string,
    previous: GrantRecord | undefined,
    tiers: ExtensionGrant[],
    afterCommit: ((tiers: ExtensionGrant[]) => Promise<void>) | undefined,
  ) => {
    try {
      await persist();
    } catch (error) {
      if (previous) records.set(pluginId, previous);
      else records.delete(pluginId);
      throw error;
    }
    await afterCommit?.(tiers);
    publish();
  };

  const ready = (async () => {
    let text: string;
    try {
      text = await readFile(deps.filePath, "utf8");
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code !== "ENOENT") {
        deps.logger.warn(undefined, "read extension grants failed", {
          code: (error as { code?: unknown } | null)?.code,
        });
      }
      return;
    }
    let parsed: z.infer<typeof grantsFileSchema> | null = null;
    try {
      const result = grantsFileSchema.safeParse(JSON.parse(text));
      parsed = result.success ? result.data : null;
    } catch {
      parsed = null;
    }
    if (!parsed) {
      // If it cannot be understood, treat it as no authorization (deny) and keep a backup as evidence; the next write will overwrite the original file.
      await backupCorruptFile(deps.filePath).catch(() => undefined);
      deps.logger.warn(undefined, "extension grants file is invalid; treating it as empty");
      return;
    }
    if (disposed) return;
    for (const [pluginId, record] of Object.entries(parsed.plugins)) records.set(pluginId, record);
    for (const [pluginId, record] of Object.entries(parsed.activations ?? {}))
      activations.set(pluginId, record);
    // Do not publish here: the static table re-read first waits for ready, and then reconcile computes the state from the manifest and publishes, avoiding first sending a state that is all inactive.
    deps.logger.info(undefined, `extension grants loaded plugins=${records.size}`);
  })();

  return {
    ready,
    onDidChange: changes.event,
    snapshot: () => current,
    covers: (pluginId, grant) => grantsCover(effective(pluginId), grant),
    reconcile(table) {
      const before = new Map(
        [...plugins.keys(), ...records.keys()].map((id) => [id, effective(id)]),
      );
      plugins.clear();
      for (const plugin of table.plugins) plugins.set(plugin.pluginId, plugin);
      let changed = false;
      for (const [pluginId, record] of records) {
        const plugin = plugins.get(pluginId);
        const extension = okExtension(plugin);
        if (!extension) continue; // Disabled or the extension cannot run: leave the record untouched.
        const declared = extension.grants;
        if (declared.length === 0) {
          // The new version no longer needs any tier: automatically narrow to empty, that is, delete the record.
          records.delete(pluginId);
          changed = true;
          deps.logger.info(
            undefined,
            `extension grants dropped plugin=${pluginId} (no longer declared)`,
          );
          continue;
        }
        if (!grantsCoverAll(record.grants, declared)) {
          // The declaration grows: back to pending authorization, the record is kept, waiting for the user to confirm in the authorization dialog.
          deps.logger.info(
            undefined,
            `extension grants need consent plugin=${pluginId} (declared grew)`,
          );
          continue;
        }
        if (needsSessionReconsent(declared, record.consentRevision)) {
          // Consent given before the session tier's meaning became wider: back to pending authorization; the narrowing and recording of the new version below proceed as usual, without raising consentRevision.
          deps.logger.info(
            undefined,
            `extension grants need consent plugin=${pluginId} (consent revision ${record.consentRevision ?? 1} < ${EXTENSION_SESSION_CONSENT_REVISION})`,
          );
        }
        const narrowed = normalizeGrants(record.grants).join(",") !== declared.join(",");
        const version = plugin?.version;
        const versionChanged = version !== undefined && version !== record.consentedVersion;
        if (!narrowed && !versionChanged) continue;
        records.set(pluginId, {
          ...record,
          grants: [...declared],
          ...(version !== undefined ? { consentedVersion: version } : {}),
        });
        changed = true;
        deps.logger.info(
          undefined,
          `extension grants ${narrowed ? "narrowed" : "kept"} plugin=${pluginId} tiers=${declared.join(",")}${versionChanged ? " (new version recorded)" : ""}`,
        );
      }
      if (changed) void persist().catch(() => undefined);
      publish();
      // A plugin whose effective tiers shrank: in-flight calls must be aborted (reported as not-granted when they end).
      return [...before].flatMap(([pluginId, held]) => {
        const next = effective(pluginId);
        return held.some((grant) => !grantsCover(next, grant)) ? [pluginId] : [];
      });
    },
    async grant(pluginId, grants, afterCommit) {
      await ready;
      const plugin = plugins.get(pluginId);
      const declared = okExtension(plugin)?.grants ?? [];
      const requested = normalizeGrants(grants);
      // The tiers shown by the dialog must equal the tiers currently declared by the manifest: if the manifest changed while the dialog was open, reconfirmation is needed.
      if (declared.length === 0 || requested.join(",") !== declared.join(",")) {
        throw new Error("the grant request does not match the plugin manifest");
      }
      const previous = records.get(pluginId);
      records.set(pluginId, {
        grants: [...declared],
        ...(plugin?.version !== undefined ? { consentedVersion: plugin.version } : {}),
        consentedAt: now(),
        consentRevision: EXTENSION_SESSION_CONSENT_REVISION,
        // Re-authorization (for example when the declaration grows) keeps the notification switch the user turned off on the detail page.
        ...(previous?.notificationsOff ? { notificationsOff: true as const } : {}),
      });
      await commit(pluginId, previous, [...declared], afterCommit);
      return [...declared];
    },
    async revoke(pluginId, afterCommit) {
      await ready;
      const record = records.get(pluginId);
      if (!record) return [];
      records.delete(pluginId);
      const revoked = normalizeGrants(record.grants);
      await commit(pluginId, record, revoked, afterCommit);
      return revoked;
    },
    async setNotificationsEnabled(pluginId, enabled, afterCommit) {
      await ready;
      const record = records.get(pluginId);
      if (!record || !grantsCover(effective(pluginId), "notifications")) {
        throw new Error("notifications are not granted to this plugin");
      }
      if (!record.notificationsOff === enabled) return false;
      const next: GrantRecord = { ...record };
      if (enabled) delete next.notificationsOff;
      else next.notificationsOff = true;
      records.set(pluginId, next);
      try {
        await persist();
      } catch (error) {
        records.set(pluginId, record);
        throw error;
      }
      await afterCommit?.();
      publish();
      return true;
    },
    holders(exclude) {
      // Look only at the session tier: a plugin holding only the notifications tier does not count as 'holding session permission' (sections 17.7, 18.1 H8).
      return current.plugins.flatMap((state) => {
        const granted = state.granted.filter(isSessionGrant);
        return state.pluginId !== exclude && granted.length > 0
          ? [{ pluginId: state.pluginId, name: state.name, granted }]
          : [];
      });
    },
    activationHold: (pluginId) => activations.get(pluginId)?.state,
    async holdActivation(pluginId, version) {
      await ready;
      const previous = activations.get(pluginId);
      activations.set(pluginId, {
        state: "pending",
        ...(version !== undefined ? { version } : {}),
        at: now(),
      });
      try {
        await persist();
      } catch (error) {
        if (previous) activations.set(pluginId, previous);
        else activations.delete(pluginId);
        throw error;
      }
    },
    async decideActivation(pluginId, allow) {
      await ready;
      const previous = activations.get(pluginId);
      if (previous?.state !== "pending") return false;
      if (allow) activations.delete(pluginId);
      else activations.set(pluginId, { ...previous, state: "declined", at: now() });
      try {
        await persist();
      } catch (error) {
        activations.set(pluginId, previous);
        throw error;
      }
      return true;
    },
    async clearActivation(pluginId) {
      await ready;
      const previous = activations.get(pluginId);
      if (!previous) return false;
      activations.delete(pluginId);
      try {
        await persist();
      } catch (error) {
        activations.set(pluginId, previous);
        throw error;
      }
      return true;
    },
    dispose() {
      disposed = true;
      changes.dispose();
    },
  };
}
