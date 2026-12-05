import { z } from "zod";

// The return of the capability models.list (docs/plugins/extension-host.md section 18.1 H9): the same view as the composer model picker.

export const extensionModelSchema = z.strictObject({
  /** `<providerId>/<modelId>`. A model id may contain `/`: to separate them, read providerId and modelId, and do not split the id. */
  id: z.string().min(1),
  providerId: z.string().min(1),
  modelId: z.string().min(1),
  /** The same as the picker, just the modelId (model config has no display name). */
  label: z.string().min(1),
  /** The provider's display name; the providerId when there is none. */
  providerName: z.string().min(1),
});
export type ExtensionModel = z.infer<typeof extensionModelSchema>;

export const extensionModelListSchema = z.array(extensionModelSchema);
