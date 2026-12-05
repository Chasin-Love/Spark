import { useEffect, useRef } from "react";
import type { IPlatformService } from "@spark/shared";
import { toast } from "@/components/ui/toast.js";
import { wipeCafeCredentials } from "@/cafe/cafeCredentialWipe.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import {
  CAFE_EXTEND_MINUTES,
  cafeMinutesLeft,
  cafeModeState,
  extendCafeDeadline,
} from "@/cafe/cafeModeTimer.js";

interface CafeSettings {
  cafeModeMinutes?: number;
  cafeModeExpiresAt?: number;
}

/**
 * Cafe mode: 5 minutes before the end, a warning with an Extend button. At the end, close this window's
 * remote sessions (never deletes files, projects or saved logins) and say so. OFF by default.
 */
export function useCafeMode(params: {
  platform: IPlatformService;
  settings: CafeSettings | null | undefined;
  update: (patch: CafeSettings) => Promise<unknown>;
  formatMessage: (id: string, values?: Record<string, string | number>) => string;
}) {
  const { platform, settings, update, formatMessage } = params;
  const { credentialService } = useBaseWorkspaceServices();
  const expiresAt = settings?.cafeModeExpiresAt ?? 0;
  const warnedFor = useRef(0);
  const endedFor = useRef(0);
  const latest = useRef({ platform, update, formatMessage, expiresAt, credentialService });
  useEffect(() => {
    latest.current = { platform, update, formatMessage, expiresAt, credentialService };
  });

  useEffect(() => {
    if (!expiresAt) return undefined;
    const extend = () => {
      const next = extendCafeDeadline(Date.now(), latest.current.expiresAt);
      void latest.current.update({ cafeModeMinutes: CAFE_EXTEND_MINUTES, cafeModeExpiresAt: next });
    };
    const tick = () => {
      const now = Date.now();
      const state = cafeModeState(now, expiresAt);
      const { formatMessage: t } = latest.current;
      if (state === "warning" && warnedFor.current !== expiresAt) {
        warnedFor.current = expiresAt;
        toast(t("cafe.warning", { minutes: cafeMinutesLeft(now, expiresAt) }), {
          variant: "warning",
          durationMs: 5 * 60_000,
          dismissible: true,
          actionLabel: t("cafe.extend", { minutes: CAFE_EXTEND_MINUTES }),
          onAction: extend,
          dedupeKey: "cafe-mode",
        });
      }
      if (state === "expired" && endedFor.current !== expiresAt) {
        endedFor.current = expiresAt;
        void (async () => {
          try {
            await latest.current.platform.disposeAllRemoteSessions?.();
          } catch {
            // closing failed: still tell the user, nothing else is touched
          }
          let wipe: Awaited<ReturnType<typeof wipeCafeCredentials>> = { status: "unsupported" };
          try {
            wipe = await wipeCafeCredentials(latest.current.credentialService);
          } catch {
            // wipe failed as a whole: say so below, nothing else is touched
            wipe = { status: "wiped", removed: 0, failed: 1 };
          }
          await latest.current.update({ cafeModeMinutes: 0, cafeModeExpiresAt: 0 });
          const message =
            wipe.status === "wiped" && wipe.failed > 0
              ? t("cafe.wipeFailed", { count: wipe.failed })
              : wipe.status === "wiped" && wipe.removed > 0
                ? t("cafe.endedWiped", { count: wipe.removed })
                : t("cafe.ended");
          toast(message, {
            variant: "warning",
            durationMs: 5 * 60_000,
            dismissible: true,
            actionLabel: t("cafe.extend", { minutes: CAFE_EXTEND_MINUTES }),
            onAction: extend,
            dedupeKey: "cafe-mode",
          });
        })();
      }
    };
    tick();
    const timer = setInterval(tick, 10_000);
    return () => clearInterval(timer);
  }, [expiresAt]);
}
