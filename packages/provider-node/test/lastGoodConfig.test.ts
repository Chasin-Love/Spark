import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NodePersonalProviderConfigRepository } from "../src/personal-provider-config-repository.js";

describe("47a a bad read keeps the last good config", () => {
  it("returns the last good snapshot and leaves the file alone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "spark47a-"));
    const filePath = join(dir, "providers.json");
    const repo = new NodePersonalProviderConfigRepository({ filePath, pollingIntervalMs: false });
    const saved = await repo.update((cur) => ({
      providers: cur.providers,
      models: cur.models,
      providerOrder: cur.providerOrder,
      defaultModelSelection: cur.defaultModelSelection,
    }));
    const good = await repo.read();
    expect(good.revision).toBe(saved.revision);
    writeFileSync(filePath, "{ not json");
    const bad = await repo.read();
    expect(bad).toBe(good);
    repo.dispose?.();
  });

  it("R1: a first read that fails for a moment is retried instead of becoming an empty config", async () => {
    const dir = mkdtempSync(join(tmpdir(), "spark-r1-"));
    const filePath = join(dir, "providers.json");
    const first = new NodePersonalProviderConfigRepository({ filePath, pollingIntervalMs: false });
    const saved = await first.update((cur) => ({
      providers: cur.providers,
      models: cur.models,
      providerOrder: cur.providerOrder,
      defaultModelSelection: cur.defaultModelSelection,
    }));
    first.dispose?.();
    const goodText = readFileSync(filePath, "utf8");
    writeFileSync(filePath, "{ not json yet");
    const fresh = new NodePersonalProviderConfigRepository({ filePath, pollingIntervalMs: false });
    setTimeout(() => writeFileSync(filePath, goodText), 200);
    const got = await fresh.read();
    expect(got.revision).toBe(saved.revision);
    fresh.dispose?.();
  });

  it("R1: a first read that keeps failing still degrades to empty and leaves the file alone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "spark-r1b-"));
    const filePath = join(dir, "providers.json");
    writeFileSync(filePath, "{ broken");
    const repo = new NodePersonalProviderConfigRepository({ filePath, pollingIntervalMs: false });
    await repo.read();
    expect(readFileSync(filePath, "utf8")).toBe("{ broken");
    repo.dispose?.();
  });

  it("a restart with a broken file falls back to the copy kept on disk and leaves the file alone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "spark-disk-copy-"));
    const filePath = join(dir, "providers.json");
    const first = new NodePersonalProviderConfigRepository({ filePath, pollingIntervalMs: false });
    const saved = await first.update((cur) => ({
      providers: cur.providers,
      models: cur.models,
      providerOrder: ["my-provider"],
      defaultModelSelection: cur.defaultModelSelection,
    }));
    await first.read();
    first.dispose?.();
    expect(readFileSync(`${filePath}.last-good`, "utf8")).toBe(readFileSync(filePath, "utf8"));
    writeFileSync(filePath, "{ broken after restart");
    const fresh = new NodePersonalProviderConfigRepository({ filePath, pollingIntervalMs: false });
    const got = await fresh.read();
    expect(got.revision).toBe(saved.revision);
    expect(readFileSync(filePath, "utf8")).toBe("{ broken after restart");
    fresh.dispose?.();
  });
});
