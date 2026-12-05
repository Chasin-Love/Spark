import { z } from "zod";

// App environment (docs/plugins/extension-host.md section 16.11): the only owner is the Renderer (the UI language exists only in the Renderer).
// Following the workbench report path: the Renderer reports to the Window Host when the language changes, and the Window Host keeps only the latest one,
// and extensions read it through the capabilities env.get / env.onDidChange.

/** A BCP 47 language tag, such as `zh-CN`, `en-US`. */
export const extensionEnvSchema = z.strictObject({
  locale: z.string().min(2).max(35),
});
export type ExtensionEnv = z.infer<typeof extensionEnvSchema>;
