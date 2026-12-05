import { useSparkStoreWithDefault } from "@/store/StoreProvider.js";

export function useIsOfficeMode(): boolean {
  return useSparkStoreWithDefault((state) => state.interfaceMode === "office", false);
}
