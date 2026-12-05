import { describe, expect, it } from "vitest";
import {
  LEGACY_LOCAL_STORAGE_KEY_MIGRATIONS,
  LEGACY_LOCAL_STORAGE_PREFIX_MIGRATIONS,
  migrateLegacyLocalStorageKeys,
} from "@spark/shared/storage-key-migration";

function createMemoryStorage(entries: Record<string, string>): Storage {
  const map = new Map(Object.entries(entries));
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => void map.delete(key),
    setItem: (key: string, value: string) => void map.set(key, value),
  };
}

describe("migrateLegacyLocalStorageKeys", () => {
  it("copies exact legacy keys and removes them", () => {
    const storage = createMemoryStorage({ "zcode-theme": "zai-dark", "zcode-locale": "en-US" });
    migrateLegacyLocalStorageKeys(storage);
    expect(storage.getItem("spark-theme")).toBe("zai-dark");
    expect(storage.getItem("spark-locale")).toBe("en-US");
    expect(storage.getItem("zcode-theme")).toBeNull();
    expect(storage.getItem("zcode-locale")).toBeNull();
  });

  it("never overwrites an existing new key", () => {
    const storage = createMemoryStorage({
      "zcode-theme": "zai-dark",
      "spark-theme": "zai-light",
    });
    migrateLegacyLocalStorageKeys(storage);
    expect(storage.getItem("spark-theme")).toBe("zai-light");
    expect(storage.getItem("zcode-theme")).toBeNull();
  });

  it("migrates prefixed key families with their suffixes", () => {
    const storage = createMemoryStorage({
      "zcode-task-order:ws-1": "[\"a\",\"b\"]",
      "zcode-v4-composer-drafts:v1:{\"scope\":1}": "{}",
      "unrelated-key": "keep",
    });
    migrateLegacyLocalStorageKeys(storage);
    expect(storage.getItem("spark-task-order:ws-1")).toBe('["a","b"]');
    expect(storage.getItem('spark-v4-composer-drafts:v1:{"scope":1}')).toBe("{}");
    expect(storage.getItem("zcode-task-order:ws-1")).toBeNull();
    expect(storage.getItem("unrelated-key")).toBe("keep");
  });

  it("has no legacy/current name collisions in the tables", () => {
    const currents = new Set(
      [...LEGACY_LOCAL_STORAGE_KEY_MIGRATIONS, ...LEGACY_LOCAL_STORAGE_PREFIX_MIGRATIONS].map(
        ([, current]) => current,
      ),
    );
    for (const [legacy] of [
      ...LEGACY_LOCAL_STORAGE_KEY_MIGRATIONS,
      ...LEGACY_LOCAL_STORAGE_PREFIX_MIGRATIONS,
    ]) {
      expect(currents.has(legacy)).toBe(false);
    }
  });
});
