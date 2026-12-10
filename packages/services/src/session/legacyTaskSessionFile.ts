import type { SparkSessionFile, SparkTaskMeta } from "@spark/shared";
import { sparkSessionFileSchema, sparkTaskMetaSchema, sparkTaskModeSchema } from "@spark/shared";

export type LegacyTaskSessionFile = Omit<SparkSessionFile, "meta"> & {
  meta: Omit<SparkTaskMeta, "mode"> & { mode?: SparkTaskMeta["mode"] };
};

const legacyTaskSessionFileSchema = sparkSessionFileSchema.extend({
  // Claude native migration deletes meta.mode along the cleaning path.
  // Legacy snapshot read/write still validates other required fields, but must no longer force the filtered fields back into the file.
  meta: sparkTaskMetaSchema.extend({
    mode: sparkTaskModeSchema.optional(),
  }),
});

export function parseLegacyTaskSessionFile(input: unknown): LegacyTaskSessionFile {
  return legacyTaskSessionFileSchema.parse(input);
}

export function safeParseLegacyTaskSessionFile(input: unknown) {
  return legacyTaskSessionFileSchema.safeParse(input);
}
