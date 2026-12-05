// @vitest-environment jsdom
// Spark-only credential recovery test (replaces the old vendor-login based end-to-end spec, which cannot run on Spark).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const service = {
  inspectStore: vi.fn(),
  recoverStore: vi.fn(),
};
vi.mock("@/hooks/useServices.js", () => ({ useServices: () => ({ credentialService: service }) }));
vi.mock("@/logger.js", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

import { useCredentialStoreRecovery } from "../src/hooks/useCredentials";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
let latest: ReturnType<typeof useCredentialStoreRecovery>;
function Probe({ enabled }: { enabled: boolean }) {
  latest = useCredentialStoreRecovery(enabled);
  return null;
}
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
async function mount(enabled = true) {
  await act(async () => { root.render(React.createElement(Probe, { enabled })); });
  await flush();
}

beforeEach(() => {
  service.inspectStore.mockReset();
  service.recoverStore.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe("credential store recovery (Spark only, no vendor login involved)", () => {
  it("a healthy store offers no recovery", async () => {
    service.inspectStore.mockResolvedValue({ status: "ok" });
    await mount();
    expect(latest.state).toBeNull();
  });
  it("a corrupt store shows the recovery state with its fingerprint", async () => {
    service.inspectStore.mockResolvedValue({ status: "corrupt", fingerprint: "fp1" });
    await mount();
    expect(latest.state).toEqual({ status: "corrupt", fingerprint: "fp1" });
  });
  it("an inspect error (permission, old host) never offers a reset", async () => {
    service.inspectStore.mockRejectedValue(new Error("EACCES"));
    await mount();
    expect(latest.state).toBeNull();
    await act(async () => { await latest.recover(); });
    expect(service.recoverStore).not.toHaveBeenCalled();
  });
  it("not on desktop: the store is never inspected", async () => {
    await mount(false);
    expect(service.inspectStore).not.toHaveBeenCalled();
    expect(latest.state).toBeNull();
  });
  it("recover() sends the same fingerprint, ends in 'recovered' with the backup path", async () => {
    service.inspectStore.mockResolvedValue({ status: "corrupt", fingerprint: "fp1" });
    service.recoverStore.mockResolvedValue({ status: "recovered", backupPath: "C:\\Users\\x\\.spark\\backup-1" });
    await mount();
    await act(async () => { await latest.recover(); });
    expect(service.recoverStore).toHaveBeenCalledWith("fp1");
    expect(latest.state).toEqual({ status: "recovered", backupPath: "C:\\Users\\x\\.spark\\backup-1" });
    expect(latest.failed).toBe(false);
    expect(latest.busy).toBe(false);
  });
  it("a second click while busy does not start a second reset", async () => {
    service.inspectStore.mockResolvedValue({ status: "corrupt", fingerprint: "fp1" });
    let finish!: (v: unknown) => void;
    service.recoverStore.mockReturnValue(new Promise((r) => { finish = r; }));
    await mount();
    await act(async () => { void latest.recover(); });
    expect(latest.busy).toBe(true);
    await act(async () => { void latest.recover(); });
    expect(service.recoverStore).toHaveBeenCalledTimes(1);
    await act(async () => { finish({ status: "recovered", backupPath: "p" }); await Promise.resolve(); });
    expect(latest.busy).toBe(false);
  });
  it("a failed reset shows the error and keeps the corrupt state so he can try again", async () => {
    service.inspectStore.mockResolvedValue({ status: "corrupt", fingerprint: "fp1" });
    service.recoverStore.mockRejectedValue(new Error("disk full"));
    await mount();
    await act(async () => { await latest.recover(); });
    expect(latest.failed).toBe(true);
    expect(latest.state?.status).toBe("corrupt");
    expect(latest.busy).toBe(false);
  });
  it("the store changed under us: state 'changed' is shown, no data lost", async () => {
    service.inspectStore.mockResolvedValue({ status: "corrupt", fingerprint: "fp1" });
    service.recoverStore.mockResolvedValue({ status: "changed" });
    await mount();
    await act(async () => { await latest.recover(); });
    expect(latest.state).toEqual({ status: "changed" });
  });
});

describe("recovery screen text and wiring", () => {
  const ui = join(__dirname, "..", "src");
  const screen = readFileSync(join(ui, "WelcomeScreen.tsx"), "utf8");
  const start = screen.indexOf("export function CredentialStoreRecovery");
  const block = screen.slice(start, screen.indexOf("\n}\n", start));
  it("offers backup-and-reset only for a corrupt store, otherwise reload", () => {
    expect(block).toContain('recovery.state?.status === "corrupt"');
    expect(block).toContain("credential-store-recovery-open");
    expect(block).toContain("credential-store-recovery-reload");
    expect(block).toContain("credential-store-recovery-confirm");
  });
  it("the reset asks first (confirm dialog) and never reloads the app by itself", () => {
    expect(block).toContain("AlertDialog");
    expect(block.match(/window\.location\.reload/g)?.length).toBe(1);
  });
  it("Root shows the screen before anything else in the app when the store is corrupt", () => {
    const root = readFileSync(join(ui, "Root.tsx"), "utf8");
    expect(root).toContain("if (credentialRecovery.state) return <CredentialStoreRecovery recovery={credentialRecovery} />;");
  });
  it("its texts exist in en-US and zh-CN (the other languages fall back to English), mention the backup, and name no vendor login", () => {
    for (const l of ["en-US", "zh-CN"]) {
      const t = readFileSync(join(ui, "i18n", "locales", `${l}.ts`), "utf8");
      for (const k of ["title", "description", "restore", "confirm", "done", "changed", "failed", "reload"]) {
        expect(t, `${l} ${k}`).toContain(`"login.credentialStore.${k}"`);
      }
    }
    const en = readFileSync(join(ui, "i18n", "locales", "en-US.ts"), "utf8");
    const texts = [...en.matchAll(/"login\.credentialStore\.\w+":\s*\n?\s*"([^"]*)"/g)].map((m) => m[1]).join(" ");
    expect(texts.length).toBeGreaterThan(200);
    expect(texts).toMatch(/back/i);
    expect(texts).not.toMatch(/z\.ai|zcode|bigmodel|browser login|china/i);
  });
});
