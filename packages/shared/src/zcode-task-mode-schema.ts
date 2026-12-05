import { z } from "zod";

// This schema is used by both the validation aggregation entry and the legacy protocol, and must live in a leaf module with no reverse dependency.
// Root cause: protocol imports it from validation, while validation imports the resource sampling schema of protocol,
// and in a clean Docker ESM/Jiti first reads a binding that is not yet initialized, so `.optional()` crashes at startup.
export const sparkTaskModeSchema = z.enum([
  "default",
  "yolo",
  "guarded",
  "plan",
  "edit",
  "acceptEdits",
  "auto",
  "dontAsk",
  "bypassPermissions",
  "autoEdit",
  "build",
]);
