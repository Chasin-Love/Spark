import { z } from "zod";

// Plugin settings (docs/plugins/extension-host.md section 16.7): the shape of the capabilities settings.get / settings.onDidChange.
// The value is the effective value of this plugin's user layer (manifest default + user layer options, including sensitive values), and the owner is the CLI.
// Given only to the caller's own plugin: the gateway injects the plugin id, and there is no plugin id in the arguments.

export const extensionSettingValueSchema = z.union([z.string(), z.number(), z.boolean()]);

export const extensionSettingsSchema = z.strictObject({
  values: z.record(z.string(), extensionSettingValueSchema),
});
export type ExtensionSettings = z.infer<typeof extensionSettingsSchema>;

// settings.update (section 18.1 H1): writes this plugin's user layer settings

/** The upper limits on the number of keys written or cleared at once, key name length and string value length: only to prevent abnormal input from inflating the RPC and config file. */
export const EXTENSION_SETTINGS_UPDATE_MAX_KEYS = 64;
export const EXTENSION_SETTINGS_KEY_MAX_LENGTH = 128;
export const EXTENSION_SETTINGS_STRING_MAX_LENGTH = 16384;

const settingKeySchema = z.string().min(1).max(EXTENSION_SETTINGS_KEY_MAX_LENGTH);

/**
 * `values` writes (an empty string is also a value), and `clear` deletes (sensitive values are deleted in both places). There must be at least one item, and the same key cannot be both written and cleared.
 * Whether a key belongs to this plugin's userConfig and whether the value type matches is checked by the Window Host against the manifest (it needs to read the plugin manifest).
 */
export const extensionSettingsUpdateSchema = z
  .strictObject({
    values: z
      .record(
        settingKeySchema,
        z.union([
          z.string().max(EXTENSION_SETTINGS_STRING_MAX_LENGTH),
          // zod 4's number itself rejects Infinity and NaN.
          z.number(),
          z.boolean(),
        ]),
      )
      .refine((values) => Object.keys(values).length <= EXTENSION_SETTINGS_UPDATE_MAX_KEYS, {
        message: `at most ${EXTENSION_SETTINGS_UPDATE_MAX_KEYS} keys`,
      })
      .optional(),
    clear: z.array(settingKeySchema).max(EXTENSION_SETTINGS_UPDATE_MAX_KEYS).optional(),
  })
  .refine((input) => Object.keys(input.values ?? {}).length > 0 || (input.clear?.length ?? 0) > 0, {
    message: "settings.update needs values or clear",
  })
  .refine((input) => !(input.clear ?? []).some((key) => Object.hasOwn(input.values ?? {}, key)), {
    message: "a key cannot be both written and cleared",
  });
export type ExtensionSettingsUpdate = z.infer<typeof extensionSettingsUpdateSchema>;
