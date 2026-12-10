import type { PrintPageToPdfResult } from "@spark/shared";
import { PlatformChannels } from "@spark/shared";
import { ipcMain } from "electron";

/** Serialize print requests of the same webContents, preventing duplicate triggers of the Chromium print pipeline */
const inFlightSenderIds = new Set<number>();

export function registerDesktopPrintToPdfIpcHandler(logger: {
  warn: (...args: unknown[]) => void;
}) {
  ipcMain.handle(PlatformChannels.PrintToPdf, async (event): Promise<PrintPageToPdfResult> => {
    const senderId = event.sender.id;
    if (inFlightSenderIds.has(senderId)) {
      return { success: false, error: "print_in_progress" };
    }
    inFlightSenderIds.add(senderId);
    try {
      const buffer = await event.sender.printToPDF({
        printBackground: true,
        // Page size is decided entirely by the @page CSS the renderer injects; the main side accepts no renderer parameters
        preferCSSPageSize: true,
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
      });
      // The Buffer may be a pooled view, so slice out an independent ArrayBuffer before structured clone
      const data = Uint8Array.from(buffer).buffer;
      return { success: true, data };
    } catch (error) {
      logger.warn(
        `[print-to-pdf] Export failed error=${error instanceof Error ? error.message : String(error)}`,
      );
      return { success: false, error: "print_failed" };
    } finally {
      inFlightSenderIds.delete(senderId);
    }
  });
}
