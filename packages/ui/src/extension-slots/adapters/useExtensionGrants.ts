import { useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { useShallow } from "zustand/react/shallow";
import {
  isSessionGrant,
  type ExtensionAuditEntry,
  type ExtensionGrant,
  type ExtensionGrantState,
} from "@spark/shared/extension-host";
import type { IExtensionGrantsService } from "@spark/services";
import {
  TID_EXTENSION_ACTIVATION_DIALOG,
  TID_EXTENSION_ENABLE_CONFIRM_DIALOG,
  TID_EXTENSION_GRANT_DIALOG,
} from "@spark/shared/test-ids";
import { toast } from "@/components/ui/toast.js";
import { useOptionalBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { useConfirmDialogStore } from "@/store/confirmDialogStore.js";
import {
  getExtensionGrantsStore,
  type ExtensionGrantsState,
} from "@/extension-slots/app/extensionGrantsStore.js";

// The Renderer entry for extension grants (docs/plugins/extension-host.md §17.7): the latest grant state, the grant dialog, revoke,
// enable confirmation, and "recent actions". The facade is registered only in the desktop local Host; Web and mobile remote control do not have it, and these entries are not shown.
// The two dialogs reuse the global ConfirmDialog (the same styles and keyboard behavior), with no separate dialog component.

const EMPTY_STORE = createStore<ExtensionGrantsState>(() => ({ snapshot: null }));

export function useExtensionGrantsService(): IExtensionGrantsService | null {
  return useOptionalBaseWorkspaceServices()?.extensionGrantsService ?? null;
}

/** Subscribe to the grant state, taking values by selector (shallow comparison). */
export function useExtensionGrantsState<T>(selector: (state: ExtensionGrantsState) => T): T {
  const service = useExtensionGrantsService();
  const entry = service ? getExtensionGrantsStore(service) : null;
  useEffect(() => entry?.retain(), [entry]);
  return useStore(entry?.store ?? EMPTY_STORE, useShallow(selector));
}

/** One plugin's grant state; null when it declares no tier and has no record. */
export function useExtensionGrantState(pluginId: string): ExtensionGrantState | null {
  return useExtensionGrantsState(
    (state) => state.snapshot?.plugins.find((plugin) => plugin.pluginId === pluginId) ?? null,
  );
}

/** The tier's display text: `Read sessions`, `Read and write sessions`. */
export function useFormatGrants(): (grants: readonly ExtensionGrant[]) => string {
  const { intl, locale } = useSparkIntl();
  return useCallback(
    (grants) =>
      new Intl.ListFormat(locale, { type: "conjunction" }).format(
        grants.map((grant) => intl.formatMessage({ id: `extensions.grants.tier.${grant}` })),
      ),
    [intl, locale],
  );
}

/**
 * Open the grant dialog (the original text of §17.7), and after confirmation grant the tier the manifest currently declares via IExtensionGrantsService.grant.
 * Returns whether it was granted.
 */
export function useRequestExtensionGrant():
  | ((state: ExtensionGrantState) => Promise<boolean>)
  | null {
  const service = useExtensionGrantsService();
  const { intl } = useSparkIntl();
  const requestConfirmation = useConfirmDialogStore((store) => store.requestConfirmation);
  const request = useCallback(
    async (state: ExtensionGrantState): Promise<boolean> => {
      if (!service || state.declared.length === 0) return false;
      const fullAccess = state.declared.includes("sessions.fullAccess");
      const writes = fullAccess || state.declared.includes("sessions.write");
      const sessions = state.declared.some(isSessionGrant);
      const notifications = state.declared.includes("notifications");
      // The title follows the session tier; when only notifications are requested the notification title is used. Body: the original text of the session tier, and when full access is requested one separate line (§17.12),
      // When notifications are requested, add a notification note (§18.1 H8).
      const description = [
        ...(sessions ? [intl.formatMessage({ id: "extensions.grants.dialog.body" })] : []),
        ...(fullAccess
          ? [intl.formatMessage({ id: "extensions.grants.dialog.fullAccessBody" })]
          : []),
        ...(notifications
          ? [intl.formatMessage({ id: "extensions.grants.dialog.notificationsBody" })]
          : []),
      ].join("\n\n");
      const confirmed = await requestConfirmation({
        title: intl.formatMessage(
          {
            id: writes
              ? "extensions.grants.dialog.titleWrite"
              : sessions
                ? "extensions.grants.dialog.titleRead"
                : "extensions.grants.dialog.titleNotifications",
          },
          { plugin: state.name },
        ),
        description,
        confirmLabel: intl.formatMessage({ id: "extensions.grants.grant" }),
        testId: TID_EXTENSION_GRANT_DIALOG,
        intent: "extension-grant",
        scrollableDescription: true,
        showKeyboardHints: false,
      });
      if (!confirmed) return false;
      try {
        await service.grant({ pluginId: state.pluginId, grants: [...state.declared] });
        logger.lifecycle.info("[extension-slots] grant", {
          pluginId: state.pluginId,
          grants: state.declared,
        });
        toast(intl.formatMessage({ id: "extensions.grants.grantedToast" }, { plugin: state.name }));
        return true;
      } catch (error) {
        // The manifest changed while the dialog was open (request expired) or the file write failed: do not show the raw error text.
        logger.lifecycle.warn("[extension-slots] grant failed", {
          pluginId: state.pluginId,
          name: error instanceof Error ? error.name : typeof error,
        });
        toast(intl.formatMessage({ id: "extensions.grants.failedToast" }), { variant: "warning" });
        return false;
      }
    },
    [intl, requestConfirmation, service],
  );
  return service ? request : null;
}

/**
 * Capability grants.request (§18.1 H12): the Window Host asks this window to show the grant dialog. It uses the same dialog
 * as the launch page's "needs authorization" (useRequestExtensionGrant); the receipt is returned only after the dialog ends and the grant call finishes, so the grant state the Window Host reads then already includes this result.
 * The user cancelling is not a failure (ok is true); ok is false only when the window could not show the dialog. Mounted in one place only (ExtensionViewsProvider).
 */
export function useExtensionGrantRequests(): void {
  const service = useExtensionGrantsService();
  const requestGrant = useRequestExtensionGrant();
  const requestGrantRef = useRef(requestGrant);
  requestGrantRef.current = requestGrant;
  useEffect(() => {
    if (!service) return;
    const entry = getExtensionGrantsStore(service);
    const release = entry.retain();
    const subscription = service.onDynamicGrantRequests(undefined)((request) => {
      void (async () => {
        const state = entry.store
          .getState()
          .snapshot?.plugins.find((plugin) => plugin.pluginId === request.pluginId);
        const ask = requestGrantRef.current;
        const shown = Boolean(state && ask && state.status === "needs-consent");
        let granted = false;
        if (state && ask && shown) granted = await ask(state);
        logger.lifecycle.info("[extension-slots] grants.request", {
          pluginId: request.pluginId,
          shown,
          granted,
        });
        await service.ackGrantRequest({
          requestId: request.requestId,
          // If the grant state has not reached this window yet (or authorization is no longer needed), do not show the dialog and return the receipt as usual: the Window Host reads its own grant state.
          ok: Boolean(ask),
          ...(ask ? {} : { error: "this window cannot ask for permissions" }),
        });
      })().catch((error: unknown) => {
        logger.lifecycle.warn("[extension-slots] grants.request ack failed", {
          name: error instanceof Error ? error.name : typeof error,
        });
      });
    });
    return () => {
      subscription.dispose();
      release();
    };
  }, [service]);
}

/** The "System notifications" switch on the detail page (§18.1 H8): changes go through IExtensionGrantsService, and the switch follows once the new grant state arrives. */
export function useSetExtensionNotifications():
  | ((state: ExtensionGrantState, enabled: boolean) => Promise<void>)
  | null {
  const service = useExtensionGrantsService();
  const { intl } = useSparkIntl();
  const set = useCallback(
    async (state: ExtensionGrantState, enabled: boolean) => {
      if (!service) return;
      try {
        await service.setNotificationsEnabled({ pluginId: state.pluginId, enabled });
        logger.lifecycle.info("[extension-slots] notifications switch", {
          pluginId: state.pluginId,
          enabled,
        });
      } catch (error) {
        logger.lifecycle.warn("[extension-slots] notifications switch failed", {
          pluginId: state.pluginId,
          name: error instanceof Error ? error.name : typeof error,
        });
        toast(intl.formatMessage({ id: "extensions.grants.failedToast" }), { variant: "warning" });
      }
    },
    [intl, service],
  );
  return service ? set : null;
}

/** Revoke all grants for this plugin. */
export function useRevokeExtensionGrant(): ((state: ExtensionGrantState) => Promise<void>) | null {
  const service = useExtensionGrantsService();
  const { intl } = useSparkIntl();
  const revoke = useCallback(
    async (state: ExtensionGrantState) => {
      if (!service) return;
      try {
        await service.revoke({ pluginId: state.pluginId });
        logger.lifecycle.info("[extension-slots] revoke", { pluginId: state.pluginId });
        toast(intl.formatMessage({ id: "extensions.grants.revokedToast" }, { plugin: state.name }));
      } catch (error) {
        logger.lifecycle.warn("[extension-slots] revoke failed", {
          pluginId: state.pluginId,
          name: error instanceof Error ? error.name : typeof error,
        });
        toast(intl.formatMessage({ id: "extensions.grants.failedToast" }), { variant: "warning" });
      }
    },
    [intl, service],
  );
  return service ? revoke : null;
}

/**
 * Enable confirmation (§17.7, user decision): when an extension already holds session permissions, enabling any plugin
 * with extension code needs one confirmation. Returns whether to continue enabling. Without the grants facade (Web, mobile, remote target) it continues directly.
 */
export function useConfirmExtensionEnable(): (
  pluginId: string,
  pluginName: string,
) => Promise<boolean> {
  const service = useExtensionGrantsService();
  const { intl, locale } = useSparkIntl();
  const formatGrants = useFormatGrants();
  const requestConfirmation = useConfirmDialogStore((store) => store.requestConfirmation);
  return useCallback(
    async (pluginId, pluginName) => {
      if (!service) return true;
      let impact;
      try {
        impact = await service.describeEnable({ pluginId });
      } catch (error) {
        // When the basis cannot be read, treat it as needing confirmation: better to ask once too often than to miss asking.
        logger.lifecycle.warn("[extension-slots] describe enable failed", {
          pluginId,
          name: error instanceof Error ? error.name : typeof error,
        });
        impact = null;
      }
      if (impact && !impact.confirm) return true;
      const holders = new Intl.ListFormat(locale, { type: "conjunction" }).format(
        (impact?.holders ?? []).map((holder) =>
          intl.formatMessage(
            { id: "extensions.grants.holder" },
            { plugin: holder.name, tiers: formatGrants(holder.granted) },
          ),
        ),
      );
      logger.lifecycle.info("[extension-slots] enable confirmation", {
        pluginId,
        holders: impact?.holders.length ?? null,
      });
      return requestConfirmation({
        title: intl.formatMessage({ id: "extensions.grants.enable.title" }, { plugin: pluginName }),
        description: intl.formatMessage(
          { id: impact ? "extensions.grants.enable.body" : "extensions.grants.enable.bodyUnknown" },
          { plugin: pluginName, holders },
        ),
        confirmLabel: intl.formatMessage({ id: "extensions.grants.enable.confirm" }),
        testId: TID_EXTENSION_ENABLE_CONFIRM_DIALOG,
        intent: "extension-enable",
        showKeyboardHints: false,
      });
    },
    [formatGrants, intl, locale, requestConfirmation, service],
  );
}

/**
 * Confirmation after installing from the plugin store and before activation (§17.7, P3b): it uses the same basis as the settings page's enable confirmation (the holder in describeEnable);
 * confirm → activate; "Do not activate" → recorded as not activated; closing the dialog → still waiting. The owner of the state is the Window Host (grants.json → static table).
 * Null when there is no grants facade (Web, mobile).
 */
export function useDecideExtensionActivation():
  | ((plugin: { pluginId: string; name: string }) => Promise<void>)
  | null {
  const service = useExtensionGrantsService();
  const { intl, locale } = useSparkIntl();
  const formatGrants = useFormatGrants();
  const requestChoice = useConfirmDialogStore((store) => store.requestChoice);
  const decide = useCallback(
    async ({ pluginId, name }: { pluginId: string; name: string }) => {
      if (!service) return;
      let impact;
      try {
        impact = await service.describeEnable({ pluginId });
      } catch (error) {
        logger.lifecycle.warn("[extension-slots] describe activation failed", {
          pluginId,
          name: error instanceof Error ? error.name : typeof error,
        });
        impact = null;
      }
      const holders = new Intl.ListFormat(locale, { type: "conjunction" }).format(
        (impact?.holders ?? []).map((holder) =>
          intl.formatMessage(
            { id: "extensions.grants.holder" },
            { plugin: holder.name, tiers: formatGrants(holder.granted) },
          ),
        ),
      );
      const choice = await requestChoice({
        title: intl.formatMessage({ id: "extensions.activation.dialog.title" }, { plugin: name }),
        description: intl.formatMessage(
          {
            id: impact
              ? "extensions.activation.dialog.body"
              : "extensions.activation.dialog.bodyUnknown",
          },
          { plugin: name, holders },
        ),
        confirmLabel: intl.formatMessage({ id: "extensions.activation.allow" }),
        cancelLabel: intl.formatMessage({ id: "extensions.activation.decline" }),
        testId: TID_EXTENSION_ACTIVATION_DIALOG,
        intent: "extension-activation",
        scrollableDescription: true,
        showKeyboardHints: false,
      });
      // Closing the dialog (Esc, backdrop) is not a decision: it stays waiting and the "needs confirmation" row is kept. Only the "Do not activate" button records not activated.
      if (choice === "dismiss") return;
      const allow = choice === "confirm";
      try {
        await service.decideActivation({ pluginId, allow });
        logger.lifecycle.info("[extension-slots] activation decided", { pluginId, allow });
        toast(
          intl.formatMessage(
            {
              id: allow
                ? "extensions.activation.allowedToast"
                : "extensions.activation.declinedToast",
            },
            { plugin: name },
          ),
        );
      } catch (error) {
        // The plugin is no longer waiting (for example another place decided first) or the file write failed: do not show the raw error text.
        logger.lifecycle.warn("[extension-slots] activation decision failed", {
          pluginId,
          allow,
          name: error instanceof Error ? error.name : typeof error,
        });
        toast(intl.formatMessage({ id: "extensions.activation.failedToast" }), {
          variant: "warning",
        });
      }
    },
    [formatGrants, intl, locale, requestChoice, service],
  );
  return service ? decide : null;
}

/**
 * "Recent activity": reads the plugin's latest audit rows. Re-read when the grant state (rev) changes: P3a audit rows are only grants and revocations,
 * and both change the grant state, so no polling is needed.
 */
export function useExtensionRecentActions(pluginId: string): ExtensionAuditEntry[] | null {
  const service = useExtensionGrantsService();
  const rev = useExtensionGrantsState((state) => state.snapshot?.rev ?? null);
  const [result, setResult] = useState<{
    pluginId: string;
    entries: ExtensionAuditEntry[];
  } | null>(null);
  useEffect(() => {
    if (!service || rev === null) return;
    let cancelled = false;
    void service.getRecentActions({ pluginId, limit: 10 }).then(
      ({ entries }) => {
        if (!cancelled) setResult({ pluginId, entries });
      },
      (error: unknown) => {
        logger.lifecycle.warn("[extension-slots] recent actions failed", {
          pluginId,
          name: error instanceof Error ? error.name : typeof error,
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [pluginId, rev, service]);
  // When rev changed and the new result has not arrived, keep the previous one for the same plugin to avoid the list flashing empty; do not keep it for a different plugin.
  return result?.pluginId === pluginId ? result.entries : null;
}
