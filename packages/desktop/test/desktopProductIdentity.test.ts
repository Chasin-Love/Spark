import { describe, expect, it } from "vitest";
import {
  resolveDesktopProductFlavor,
  resolveDesktopProductIdentity,
  resolveWindowsAppUserModelId,
} from "../scripts/desktop-product-identity.mjs";
import { shouldShowDesktopUpdateEntry } from "../../ui/src/lib/desktopUpdateMenu";

describe("desktop product identity (Spark private copy v145)", () => {
  it("is always plain Spark, whatever SPARK_ENV or SPARK_PREVIEW_IDENTITY say", () => {
    for (const env of [
      {},
      { SPARK_ENV: "test" },
      { SPARK_ENV: "production" },
      { SPARK_ENV: "staging" },
      { SPARK_ENV: "production", SPARK_PREVIEW_IDENTITY: "1" },
    ]) {
      expect(resolveDesktopProductFlavor(env)).toBe("production");
      expect(resolveDesktopProductIdentity(env).productName).toBe("Spark");
      expect(resolveWindowsAppUserModelId(env)).toBe("dev.spark.app");
    }
  });

  it("never shows the vendor update entry", () => {
    expect(shouldShowDesktopUpdateEntry("production")).toBe(false);
    expect(shouldShowDesktopUpdateEntry("preview")).toBe(false);
  });
});
