import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createLegacyCredentialCipher } from "@spark/shared/credential-security";
import { createCredentialService } from "../src/credential/credentialService.js";

describe("credential service: cafe mode key list and batch delete", () => {
  it("lists names only and deletes several keys at once", async () => {
    const dir = mkdtempSync(join(tmpdir(), "spark-cafe-cred-"));
    process.env["SPARK_CREDENTIALS_FILE"] = join(dir, "credentials.json");
    const service = createCredentialService({ cipherProvider: createLegacyCredentialCipher(process.env) });
    await service.save("a", "1");
    await service.save("b", "2");
    await service.save("c", "3");
    expect((await service.listKeyNames()).sort()).toEqual(["a", "b", "c"]);
    expect(await service.deleteKeys(["b", "c", "zzz"])).toBe(1 + 1);
    expect(await service.listKeyNames()).toEqual(["a"]);
    expect(await service.load("a")).toBe("1");
    expect(await service.deleteKeys([])).toBe(0);
  });
});
