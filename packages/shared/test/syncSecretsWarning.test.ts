import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ui = resolve(import.meta.dirname, "../../ui/src");
describe("sync dialog secrets warning", () => {
  const src = readFileSync(resolve(ui, "data-sync/ui/DataSyncDialogFooter.tsx"), "utf8");
  it("shows a warning on every non-provider view", () => {
    expect(src).toContain("remoteSync.warning.secrets");
    expect(src).toContain('data-testid="remote-sync-secrets-warning"');
  });
  it("the warning never disables anything", () => {
    const warn = src.slice(src.indexOf("export function DialogFooterBar"), src.indexOf("type DialogFooterBarProps"));
    expect(warn).not.toMatch(/disabled|onClick/);
  });
  it("5 locales carry the text", () => {
    for (const l of ["en-US", "zh-CN", "ja-JP", "ko-KR", "ru-RU"])
      expect(readFileSync(resolve(ui, `i18n/locales/${l}.ts`), "utf8")).toContain('"remoteSync.warning.secrets"');
  });
});
