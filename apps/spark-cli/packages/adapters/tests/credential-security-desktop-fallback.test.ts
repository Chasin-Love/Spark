import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  createLegacyCredentialCipher,
  createSystemCredentialCipher,
  enablePrivateFileKeyFallback,
  prepareServerCredentialStorage,
  type CredentialKeyStore,
  type CredentialStoreResetEvent,
} from "@spark/shared/credential-security";
import { createSharedSparkCredentialStore } from "../src/auth/shared-credentials.js";

// The fallback switch is process-level: this file runs standalone (vitest isolates per file), simulating Desktop Main with fallback on
// (same on macOS, Windows, Linux). The default behavior with it off (Server / standalone CLI) is covered by
// credential-security.test.ts.
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
let fallbacks = 0;
let lastFallbackReason: unknown;
let enabled = false;
const resets: CredentialStoreResetEvent[] = [];
const resetWaiters: Array<(event: CredentialStoreResetEvent) => void> = [];
beforeAll(() => {
  enabled = enablePrivateFileKeyFallback({
    onFallback: (diagnostic) => {
      fallbacks++;
      lastFallbackReason = diagnostic;
    },
    onReset: (event) => {
      resets.push(event);
      resetWaiters.shift()?.(event);
    },
  });
});
// Auto-reset runs in the background; the test waits by notification order instead of guessing completion timing with timers.
function nextReset(): Promise<CredentialStoreResetEvent> {
  return new Promise((resolve) => resetWaiters.push(resolve));
}

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "zcode-desktop-key-fallback-"));
  dirs.push(dir);
  return {
    dir,
    file: join(dir, "credentials.json"),
    secretFile: join(dir, "credential-secret"),
    sourceFile: join(dir, "credential-source"),
  };
}
type Fixture = Awaited<ReturnType<typeof setup>>;
// Each injected KeyStore instance has an independent key cache, equivalent to a new process.
function unavailableKeyStore(error: unknown = new Error("Secret Service is not available")) {
  const calls = { get: 0, set: 0 };
  return {
    calls,
    keyStore: {
      get: async (): Promise<string | null> => {
        calls.get++;
        throw error;
      },
      set: async () => {
        calls.set++;
        throw error;
      },
    } satisfies CredentialKeyStore,
  };
}
function workingKeyStore(initial: string | null = null) {
  let saved = initial;
  return {
    keyStore: {
      get: async () => saved,
      set: async (value: string) => {
        saved = value;
      },
    } satisfies CredentialKeyStore,
  };
}
// One system-store entry shared by multiple "processes": each process() returns a new KeyStore instance (independent key cache).
function sharedKeychain() {
  let saved: string | null = null;
  return {
    remove: () => {
      saved = null;
    },
    process: (): CredentialKeyStore => ({
      get: async () => saved,
      set: async (value: string) => {
        saved = value;
      },
    }),
  };
}
const errorCode = (promise: Promise<unknown>) =>
  promise.then(
    () => "ok",
    (error: { code?: string }) => error?.code,
  );
const OS_VALUE = `enc:v2:os:${"a".repeat(24)}:x.y.z`;
const ENV_VALUE = `enc:v2:env:${"b".repeat(24)}:x.y.z`;
async function backups(fixture: Fixture, prefix: string) {
  return (await readdir(fixture.dir)).filter((name) => name.startsWith(prefix));
}

describe("Desktop private file key fallback", () => {
  it("is enabled before the first credential access", () => {
    expect(enabled).toBe(true);
  });

  it("saves a login without the OS store and reuses the private key without touching it", async () => {
    const fixture = await setup();
    const first = unavailableKeyStore();
    const store = createSharedSparkCredentialStore({
      filePath: fixture.file,
      cipher: createSystemCredentialCipher({ filePath: fixture.file, env: {}, ...first }),
    });
    const before = fallbacks;
    await store.save("zcodejwttoken", "fallback-login-token");
    expect(fallbacks).toBe(before + 1);
    // The fallback carries the stage where the system store failed, for diagnosis; no native error body is included.
    expect(lastFallbackReason).toEqual({ stage: "read" });
    expect(JSON.parse(await readFile(fixture.file, "utf8")).zcodejwttoken).toMatch(/^enc:v2:env:/);
    // Fix reason: after this file grew from Linux-only to all platforms, the 0600 assertion always failed on Windows (stat reports 0666).
    // Windows has no POSIX permission bits, and the private file relies on the user directory's NTFS ACL (see the credential storage spec); consistent with the same-directory
    // credential-security.test.ts, permissions are asserted only on non-Windows.
    if (process.platform !== "win32")
      expect((await stat(fixture.secretFile)).mode & 0o777).toBe(0o600);
    expect((await readdir(fixture.dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    await expect(readFile(fixture.sourceFile, "utf8")).rejects.toHaveProperty("code", "ENOENT");

    const next = unavailableKeyStore();
    const reopened = createSharedSparkCredentialStore({
      filePath: fixture.file,
      cipher: createSystemCredentialCipher({ filePath: fixture.file, env: {}, ...next }),
    });
    expect(await reopened.load("zcodejwttoken")).toBe("fallback-login-token");
    expect(next.calls).toEqual({ get: 0, set: 0 });
    expect(fallbacks).toBe(before + 1);
  });

  it("migrates a legacy Desktop login after the OS prompt is dismissed, without re-authorization", async () => {
    const fixture = await setup();
    const legacy = createLegacyCredentialCipher({});
    await writeFile(
      fixture.file,
      JSON.stringify({ zcodejwttoken: legacy.encrypt("legacy-token"), plain: "plain-value" }),
    );
    const store = createSharedSparkCredentialStore({
      filePath: fixture.file,
      cipher: createSystemCredentialCipher({
        filePath: fixture.file,
        env: {},
        ...unavailableKeyStore(),
      }),
    });
    expect(await store.loadMany(["zcodejwttoken", "plain"])).toEqual({
      zcodejwttoken: "legacy-token",
      plain: "plain-value",
    });
    const raw = JSON.parse(await readFile(fixture.file, "utf8"));
    expect(raw.zcodejwttoken).toMatch(/^enc:v2:env:/);
    expect(raw.plain).toMatch(/^enc:v2:env:/);
  });

  it("keeps a working OS store as the key source", async () => {
    const fixture = await setup();
    const cipher = createSystemCredentialCipher({
      filePath: fixture.file,
      env: {},
      ...workingKeyStore(),
    });
    expect(await cipher.encrypt("token")).toMatch(/^enc:v2:os:/);
    expect(await readFile(fixture.sourceFile, "utf8")).toBe("os\n");
    await expect(stat(fixture.secretFile)).rejects.toHaveProperty("code", "ENOENT");
  });

  it("keeps explicit managed configuration ahead of the OS store and the fallback", async () => {
    const fixture = await setup();
    const unavailable = unavailableKeyStore();
    const cipher = createSystemCredentialCipher({
      filePath: fixture.file,
      env: { SPARK_CREDENTIAL_SECRET: "explicit-managed-secret-0123456789" },
      ...unavailable,
    });
    expect(await cipher.encrypt("token")).toMatch(/^enc:v2:env:/);
    await expect(stat(fixture.secretFile)).rejects.toHaveProperty("code", "ENOENT");
    expect(unavailable.calls.get).toBe(0);
  });

  it("converges concurrent first-time fallbacks on one private key", async () => {
    const fixture = await setup();
    const ciphers = Array.from({ length: 6 }, () =>
      createSystemCredentialCipher({ filePath: fixture.file, env: {}, ...unavailableKeyStore() }),
    );
    const values = await Promise.all(ciphers.map((cipher, index) => cipher.encrypt(`v${index}`)));
    expect(new Set(values.map((value) => value.split(":")[3])).size).toBe(1);
    for (const [index, value] of values.entries()) {
      expect(await ciphers[(index + 1) % ciphers.length]!.decrypt(value)).toBe(`v${index}`);
    }
  });

  it("keeps remote preparation idempotent", async () => {
    const fixture = await setup();
    await prepareServerCredentialStorage({ filePath: fixture.file, env: {} });
    const prepared = await readFile(fixture.secretFile, "utf8");
    await prepareServerCredentialStorage({ filePath: fixture.file, env: {} });
    expect(await readFile(fixture.secretFile, "utf8")).toBe(prepared);
    // Windows has no POSIX permission bits (same reason as above); 0600 is asserted only on non-Windows.
    if (process.platform !== "win32")
      expect((await stat(fixture.secretFile)).mode & 0o777).toBe(0o600);
  });
});

describe("Desktop automatic reset of a bound credential store", () => {
  it.each([
    [
      "an OS source marker",
      "read",
      async (f: Fixture) => {
        await writeFile(f.sourceFile, "os\n");
        await writeFile(f.file, JSON.stringify({ token: OS_VALUE }));
      },
      () => unavailableKeyStore(),
    ],
    [
      "v2:os data written before the marker existed",
      "read",
      (f: Fixture) => writeFile(f.file, JSON.stringify({ token: OS_VALUE })),
      () => unavailableKeyStore(),
    ],
    [
      "v2:env data whose key file was lost",
      "managed",
      (f: Fixture) => writeFile(f.file, JSON.stringify({ token: ENV_VALUE })),
      () => unavailableKeyStore(),
    ],
  ])(
    "resets a store bound to %s after the failed request, then falls back on the next login",
    async (_name, stage, arrange, keyStoreOf) => {
      const fixture = await setup();
      await arrange(fixture);
      const original = await readFile(fixture.file);
      const generationBefore = await readFile(`${fixture.file}.recovery-generation`, "utf8").catch(
        () => "",
      );
      const cipher = createSystemCredentialCipher({
        filePath: fixture.file,
        env: {},
        ...keyStoreOf(),
      });
      const reset = nextReset();
      // The failing request itself does not switch sources: it may come from a Host currently holding the credentials file lock.
      expect(await errorCode(cipher.encrypt("token"))).toBe(
        "CREDENTIAL_SECURE_STORAGE_UNAVAILABLE",
      );
      const event = await reset;
      expect(event).toMatchObject({ status: "reset", diagnostic: { stage }, clearedEntries: 1 });
      expect(JSON.parse(await readFile(fixture.file, "utf8"))).toEqual({});
      // The backup keeps the old ciphertext byte for byte, kept permanently for later recovery.
      const [backup] = await backups(fixture, "credentials.json.key-unavailable-");
      expect(backup).toBeDefined();
      expect(event.status === "reset" && event.backupPath).toBe(join(fixture.dir, backup!));
      expect((await readFile(join(fixture.dir, backup!))).equals(original)).toBe(true);
      await expect(readFile(fixture.sourceFile, "utf8")).rejects.toHaveProperty("code", "ENOENT");
      // Advances the recovery generation, invalidating cross-process stale reads and writes.
      expect(await readFile(`${fixture.file}.recovery-generation`, "utf8")).not.toBe(
        generationBefore,
      );

      // The same process needs no restart: the failure cache is cleared, re-login goes through the fallback, and it clears only once.
      const store = createSharedSparkCredentialStore({ filePath: fixture.file, cipher });
      await store.save("zcodejwttoken", "after-reset");
      expect(JSON.parse(await readFile(fixture.file, "utf8")).zcodejwttoken).toMatch(
        /^enc:v2:env:/,
      );
      const reopened = createSharedSparkCredentialStore({
        filePath: fixture.file,
        cipher: createSystemCredentialCipher({
          filePath: fixture.file,
          env: {},
          ...unavailableKeyStore(),
        }),
      });
      expect(await reopened.load("zcodejwttoken")).toBe("after-reset");
      expect(await backups(fixture, "credentials.json.key-unavailable-")).toHaveLength(1);
    },
  );

  it.each([
    ["missing", null],
    ["invalid", "not-a-valid-key"],
  ])(
    "resets when the OS entry is %s and re-creates an OS key when the store works",
    async (stage, entry) => {
      const fixture = await setup();
      await writeFile(fixture.sourceFile, "os\n");
      await writeFile(fixture.file, JSON.stringify({ token: OS_VALUE }));
      const working = workingKeyStore(entry);
      const cipher = createSystemCredentialCipher({ filePath: fixture.file, env: {}, ...working });
      const reset = nextReset();
      expect(await errorCode(cipher.decrypt(OS_VALUE))).toBe(
        "CREDENTIAL_SECURE_STORAGE_UNAVAILABLE",
      );
      expect(await reset).toMatchObject({ status: "reset", diagnostic: { stage } });
      if (stage === "missing") {
        // The source is re-resolved, not pinned to file: when the system store is available, the system key is rebuilt.
        expect(await cipher.encrypt("token")).toMatch(/^enc:v2:os:/);
        expect(await readFile(fixture.sourceFile, "utf8")).toBe("os\n");
      } else {
        // The old entry is not deleted; when still invalid, it falls back to the private file.
        expect(await cipher.encrypt("token")).toMatch(/^enc:v2:env:/);
      }
    },
  );

  it("moves an invalid private key file aside so the reset does not loop", async () => {
    const fixture = await setup();
    await writeFile(fixture.file, JSON.stringify({ token: ENV_VALUE }));
    // Files outside 32-4096 bytes are invalid on all platforms (Windows does not check permission bits).
    await writeFile(fixture.secretFile, "short", { mode: 0o600 });
    const cipher = createSystemCredentialCipher({
      filePath: fixture.file,
      env: {},
      ...unavailableKeyStore(),
    });
    const reset = nextReset();
    expect(await errorCode(cipher.encrypt("token"))).toBe("CREDENTIAL_SECURE_STORAGE_UNAVAILABLE");
    const event = await reset;
    expect(event).toMatchObject({ status: "reset", diagnostic: { stage: "managed" } });
    const [moved] = await backups(fixture, "credential-secret.invalid-");
    expect(await readFile(join(fixture.dir, moved!), "utf8")).toBe("short");
    expect(await cipher.encrypt("token")).toMatch(/^enc:v2:env:/);
    expect(await readFile(fixture.secretFile, "utf8")).not.toBe("short");
  });

  it("only moves an invalid private key file when no data depends on it", async () => {
    const fixture = await setup();
    await writeFile(fixture.file, JSON.stringify({ plain: "plain-value" }));
    await writeFile(fixture.secretFile, "short", { mode: 0o600 });
    const store = createSharedSparkCredentialStore({
      filePath: fixture.file,
      cipher: createSystemCredentialCipher({
        filePath: fixture.file,
        env: {},
        ...unavailableKeyStore(),
      }),
    });
    const reset = nextReset();
    expect(await errorCode(store.load("plain"))).toBe("CREDENTIAL_SECURE_STORAGE_UNAVAILABLE");
    expect(await reset).toMatchObject({ status: "reset", clearedEntries: 0 });
    expect(await backups(fixture, "credentials.json.key-unavailable-")).toEqual([]);
    expect(await store.load("plain")).toBe("plain-value");
  });

  it("resets once when several processes fail on the same store", async () => {
    const fixture = await setup();
    await writeFile(fixture.sourceFile, "os\n");
    await writeFile(fixture.file, JSON.stringify({ token: OS_VALUE }));
    const ciphers = Array.from({ length: 3 }, () =>
      createSystemCredentialCipher({ filePath: fixture.file, env: {}, ...unavailableKeyStore() }),
    );
    const events = Array.from({ length: 3 }, () => nextReset());
    // Started together: all three "processes" fail before the reset; once the first-finishing reset unbinds, the others' rechecks no longer qualify and give up.
    const codes = await Promise.all(ciphers.map((cipher) => errorCode(cipher.encrypt("token"))));
    expect(codes).toEqual(Array(3).fill("CREDENTIAL_SECURE_STORAGE_UNAVAILABLE"));
    const statuses = (await Promise.all(events)).map((event) => event.status).sort();
    expect(statuses).toEqual(["reset", "skipped", "skipped"]);
    expect(await backups(fixture, "credentials.json.key-unavailable-")).toHaveLength(1);
  });

  it.each([
    [
      "the native module failed to load",
      // Consistent with the controlled error shape thrown when systemKeyStore fails to load the native module.
      Object.assign(new Error("load failed"), {
        code: "CREDENTIAL_SECURE_STORAGE_UNAVAILABLE",
        diagnostic: { stage: "load" },
      }),
      async (f: Fixture) => {
        await writeFile(f.sourceFile, "os\n");
        await writeFile(f.file, JSON.stringify({ token: OS_VALUE }));
      },
    ],
    [
      "the source marker is invalid",
      new Error("unused"),
      async (f: Fixture) => {
        await writeFile(f.sourceFile, "invalid\n");
        await writeFile(f.file, JSON.stringify({ token: OS_VALUE }));
      },
    ],
  ])("keeps the store when %s", async (_name, error, arrange) => {
    const fixture = await setup();
    await arrange(fixture);
    const original = await readFile(fixture.file);
    const before = resets.length;
    const cipher = createSystemCredentialCipher({
      filePath: fixture.file,
      env: {},
      ...unavailableKeyStore(error),
    });
    expect(await errorCode(cipher.encrypt("token"))).toBe("CREDENTIAL_SECURE_STORAGE_UNAVAILABLE");
    // A non-triggering failure schedules no reset; one more request hits the same cache, confirming the file is unchanged.
    expect(await errorCode(cipher.encrypt("token"))).toBe("CREDENTIAL_SECURE_STORAGE_UNAVAILABLE");
    expect(resets.length).toBe(before);
    expect((await readFile(fixture.file)).equals(original)).toBe(true);
    expect(await backups(fixture, "credentials.json.key-unavailable-")).toEqual([]);
  });

  it("does not reconfigure after the process already loaded a default key", async () => {
    const fixture = await setup();
    // The invalid-source marker makes the default KeyStore fail before accessing the system store, registering only the in-process load result.
    await writeFile(fixture.sourceFile, "invalid\n");
    const cipher = createSystemCredentialCipher({ filePath: fixture.file, env: {} });
    expect(await errorCode(cipher.encrypt("token"))).toBe("CREDENTIAL_SECURE_STORAGE_UNAVAILABLE");
    expect(enablePrivateFileKeyFallback()).toBe(false);
  });
});

describe("new OS ciphertext requires an OS source marker", () => {
  it("rejects a stale cached OS key writing after the store was reset", async () => {
    const fixture = await setup();
    const store = createSharedSparkCredentialStore({
      filePath: fixture.file,
      cipher: createSystemCredentialCipher({
        filePath: fixture.file,
        env: {},
        ...workingKeyStore(),
      }),
    });
    await store.save("first", "value");
    // Simulates another process's auto-reset: clears the store and unbinds; this process still caches the system key.
    await writeFile(fixture.file, "{}\n");
    await rm(fixture.sourceFile);
    expect(await errorCode(store.save("second", "value"))).toBe(
      "CREDENTIAL_SECURE_STORAGE_UNAVAILABLE",
    );
    expect(await readFile(fixture.file, "utf8")).toBe("{}\n");
  });

  // Review repro: after the missing reset, Desktop re-login builds a new system key and pins os again, while the old process keeps writing with the cached
  // old key; the marker check lets it through, the save succeeds, but a cold start cannot decrypt (it would overwrite the just-saved new login).
  it("switches a process with a stale cached OS key to the re-created key after a reset", async () => {
    const fixture = await setup();
    const keychain = sharedKeychain();
    const storeOf = () =>
      createSharedSparkCredentialStore({
        filePath: fixture.file,
        cipher: createSystemCredentialCipher({
          filePath: fixture.file,
          env: {},
          keyStore: keychain.process(),
        }),
      });
    const stale = storeOf();
    await stale.save("old", "old-value");
    keychain.remove();
    const desktop = storeOf();
    const reset = nextReset();
    expect(await errorCode(desktop.load("old"))).toBe("CREDENTIAL_SECURE_STORAGE_UNAVAILABLE");
    expect(await reset).toMatchObject({ status: "reset", diagnostic: { stage: "missing" } });
    await desktop.save("new", "desktop-login");
    await stale.save("new", "stale-overwrite");
    await stale.save("later", "stale-later");
    expect(await storeOf().loadMany(["new", "later"])).toEqual({
      new: "stale-overwrite",
      later: "stale-later",
    });
  });

  // Review repro (Host encrypts via the credential bridge through Main): encryption finished before the auto-reset, the write landed after it, and old-key ciphertext
  // overwrote the new login while returning success. The writer must claim the generation before encryption, and the in-lock generation fence rejects this write.
  it("rejects a save whose ciphertext was produced before a reset", async () => {
    const fixture = await setup();
    const keychain = sharedKeychain();
    const owner = createSystemCredentialCipher({
      filePath: fixture.file,
      env: {},
      keyStore: keychain.process(),
    });
    // Simulates the credential bridge: the key owner finishes encryption, and the reply can be delivered to the writer late.
    let holdNextReply = false;
    let replyHeld!: () => void;
    let deliver!: () => void;
    const held = new Promise<void>((resolve) => (replyHeld = resolve));
    const delivered = new Promise<void>((resolve) => (deliver = resolve));
    const bridged = {
      ...owner,
      async encrypt(value: string) {
        const encrypted = await owner.encrypt(value);
        if (holdNextReply) {
          holdNextReply = false;
          replyHeld();
          await delivered;
        }
        return encrypted;
      },
    };
    const writer = createSharedSparkCredentialStore({ filePath: fixture.file, cipher: bridged });
    await writer.save("old", "old-value");
    holdNextReply = true;
    const stale = errorCode(writer.save("new", "stale-value"));
    await held;
    keychain.remove();
    const desktop = createSharedSparkCredentialStore({
      filePath: fixture.file,
      cipher: createSystemCredentialCipher({
        filePath: fixture.file,
        env: {},
        keyStore: keychain.process(),
      }),
    });
    const reset = nextReset();
    expect(await errorCode(desktop.load("old"))).toBe("CREDENTIAL_SECURE_STORAGE_UNAVAILABLE");
    expect(await reset).toMatchObject({ status: "reset", diagnostic: { stage: "missing" } });
    await desktop.save("new", "desktop-login");
    deliver();
    expect(await stale).toBe("SPARK_CREDENTIAL_STORE_CHANGED");
    expect(await desktop.load("new")).toBe("desktop-login");
    // The retry switches to the current key.
    await writer.save("new", "retried-value");
    expect(await desktop.load("new")).toBe("retried-value");
  });

  it("keeps existing OS ciphertext without a marker when another writer rewrites the record", async () => {
    const fixture = await setup();
    await writeFile(fixture.file, JSON.stringify({ legacy: OS_VALUE }));
    const store = createSharedSparkCredentialStore({
      filePath: fixture.file,
      cipher: createSystemCredentialCipher({
        filePath: fixture.file,
        env: { SPARK_CREDENTIAL_SECRET: "explicit-managed-secret-0123456789" },
      }),
    });
    await store.save("server", "value");
    const raw = JSON.parse(await readFile(fixture.file, "utf8"));
    expect(raw.legacy).toBe(OS_VALUE);
    expect(raw.server).toMatch(/^enc:v2:env:/);
  });

  it("allows env ciphertext in a store pinned to the OS source", async () => {
    const fixture = await setup();
    await writeFile(fixture.sourceFile, "os\n");
    const store = createSharedSparkCredentialStore({
      filePath: fixture.file,
      cipher: createSystemCredentialCipher({
        filePath: fixture.file,
        env: { SPARK_CREDENTIAL_SECRET: "explicit-managed-secret-0123456789" },
      }),
    });
    await store.save("server", "value");
    expect(await store.load("server")).toBe("value");
  });
});
