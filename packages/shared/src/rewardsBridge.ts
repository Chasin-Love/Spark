import { rewardsContextSchema, type RewardsContext } from "./rewardsEmbedded.js";

/** This function is serialized by preload into the web main world, so it cannot reference runtime variables outside the module. */
export function installRewardsPageBridge() {
  // A persistent partition may keep the last account; clear it before the business script runs, and wait for this App injection to finish.
  const storage = (globalThis as unknown as { localStorage: { removeItem: (key: string) => void } })
    .localStorage;
  for (const key of [
    "oauth:zai:access_token",
    "oauth:zai_cn:access_token",
    "oauth:bigmodel:access_token",
    "oauth:active_provider",
    "forgejwttoken",
  ])
    storage.removeItem(key);
  const window = (
    globalThis as unknown as {
      window: { addEventListener: (event: string, callback: (event: Event) => void) => void };
    }
  ).window;
  let current: RewardsContext | null = null;
  const listeners = {
    theme: new Set<(value: unknown) => void>(),
    locale: new Set<(value: unknown) => void>(),
    auth: new Set<(value: unknown) => void>(),
  };
  window.addEventListener("forge-rewards-context", (event) => {
    const next = (event as CustomEvent).detail;
    if (
      !next ||
      !["zai-light", "zai-dark"].includes(next.theme) ||
      !["zh-CN", "en-US"].includes(next.locale) ||
      !next.auth ||
      !["ready", "anonymous"].includes(next.auth.status) ||
      ![null, "zai", "zai_cn", "bigmodel"].includes(next.auth.provider) ||
      !Number.isSafeInteger(next.auth.revision) ||
      next.auth.revision < 0
    )
      return;
    const previous = current;
    current = next;
    for (const key of ["theme", "locale", "auth"] as const) {
      if (JSON.stringify(previous?.[key]) !== JSON.stringify(next[key])) {
        for (const callback of listeners[key]) callback(next[key]);
      }
    }
  });
  Object.defineProperty(window, "forgeBridge", {
    configurable: false,
    writable: false,
    value: {
      // Object methods do not introduce the esbuild keepNames helper closure; once serialized into the main world they can run on their own.
      getTheme() {
        return current?.theme ?? null;
      },
      getLang() {
        return current?.locale ?? null;
      },
      getAuthState() {
        return current?.auth ?? null;
      },
      onThemeChange(callback: (value: unknown) => void) {
        listeners.theme.add(callback);
        return () => listeners.theme.delete(callback);
      },
      onLangChange(callback: (value: unknown) => void) {
        listeners.locale.add(callback);
        return () => listeners.locale.delete(callback);
      },
      onAuthChange(callback: (value: unknown) => void) {
        listeners.auth.add(callback);
        return () => listeners.auth.delete(callback);
      },
    },
  });
}

export function createRewardsInjectionScript(
  context: RewardsContext,
  credentials: { oauth?: string | null; jwt?: string | null },
  expectedUrl?: string,
): string {
  const snapshot = rewardsContextSchema.parse(context);
  const values =
    snapshot.auth.status === "ready"
      ? {
          [`oauth:${snapshot.auth.provider}:access_token`]: credentials.oauth?.trim() || null,
          forgejwttoken: credentials.jwt?.trim() || null,
          "oauth:active_provider": snapshot.auth.provider,
        }
      : {};
  return `(() => {
    ${expectedUrl ? `if (window.location.href !== ${JSON.stringify(expectedUrl)}) return;` : ""}
    for (const key of ["oauth:zai:access_token", "oauth:zai_cn:access_token", "oauth:bigmodel:access_token", "oauth:active_provider", "forgejwttoken"]) localStorage.removeItem(key);
    for (const [key, value] of Object.entries(${JSON.stringify(values)})) if (value) localStorage.setItem(key, value);
    window.dispatchEvent(new CustomEvent("forge-rewards-context", { detail: ${JSON.stringify(snapshot)} }));
  })()`;
}
