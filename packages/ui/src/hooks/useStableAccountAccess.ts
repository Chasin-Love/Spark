import { useRef } from "react";
import type { SparkAccountAccess, SparkProviderAccountAccess } from "@spark/shared";

type StableAccountAccess = SparkProviderAccountAccess | SparkAccountAccess;

/** Schema parsing produces a new object for the same Account Access; the hook dependency must be stable by config value. */
export function useStableAccountAccess(
  accountAccess: StableAccountAccess | null | undefined,
): StableAccountAccess | undefined {
  const normalized = accountAccess ?? undefined;
  const key = JSON.stringify(accountAccess ?? null);
  const stable = useRef({ key, value: normalized });
  if (stable.current.key !== key) {
    stable.current = { key, value: normalized };
  }
  return stable.current.value;
}
