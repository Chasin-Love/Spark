// Spark "Model usage" screen: IPC handler. Read only; the ledger stays on this machine.
import { ipcMain } from "electron";
import { PlatformChannels } from "@spark/shared";
import { readSparkUsageSummary } from "./sparkUsageLedgerRead.js";

export function registerSparkUsageIpcHandler(): void {
  ipcMain.handle(PlatformChannels.GetSparkUsageSummary, () => readSparkUsageSummary());
}
