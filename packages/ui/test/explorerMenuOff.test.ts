import { describe, expect, it } from "vitest";
import {
  buildWindowsOpenFolderRegistryOperations,
  buildWindowsOpenFolderRemoveOperations,
  isWindowsOpenFolderMenuEnabled,
  installWindowsOpenFolderContextMenu,
} from "../../desktop/src/main/desktopWindowsOpenFolderContextMenu";

describe("Explorer right-click entry is off by default", () => {
  it("is enabled only with SPARK_EXPLORER_MENU=1", () => {
    expect(isWindowsOpenFolderMenuEnabled({})).toBe(false);
    expect(isWindowsOpenFolderMenuEnabled({ SPARK_EXPLORER_MENU: "0" })).toBe(false);
    expect(isWindowsOpenFolderMenuEnabled({ SPARK_EXPLORER_MENU: "1" })).toBe(true);
  });
  it("removal touches only our own keys and never adds", () => {
    const ops = buildWindowsOpenFolderRemoveOperations();
    // Spark key pair (current installs) + `Forge` key pair (legacy recognizer for old installs).
    expect(ops).toHaveLength(4);
    for (const op of ops) {
      expect(op.args[0]).toBe("delete");
      expect(op.args[1]).toMatch(/^HKCU\\Software\\Classes\\(Directory|Drive)\\shell\\(Spark\.OpenInSpark|Forge\.OpenInForge)$/);
    }
  });
  it("install does nothing on non-Windows and writes nothing by default", async () => {
    const logs: string[] = [];
    await installWindowsOpenFolderContextMenu({ platform: "linux", executablePath: "x", argv: [], isDefaultApp: false, locale: "en-US" as never, logger: { info: (m: unknown) => logs.push(String(m)), warn: () => undefined } });
    expect(logs).toHaveLength(0);
    expect(buildWindowsOpenFolderRegistryOperations({ executablePath: "x", locale: "en-US" as never }).every((o) => o.args[0] === "add")).toBe(true);
  });
});
