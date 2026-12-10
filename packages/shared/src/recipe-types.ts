import { z } from "zod";
import { modelSelectionSchema } from "./model-selection.js";
import { submissionModeSchema } from "./forge-protocol-v4/submission.js";

/**
 * A Recipe (idea 6, inspired by Goose recipes, own code): a saved one-click starter.
 * Unlike an Automation it has no schedule and never runs in the background - Start opens a new
 * interactive chat and sends the saved prompt as the first message. Stored on AppSettings.recipes.
 */
export const SPARK_RECIPE_TITLE_MAX_LENGTH = 80;
export const SPARK_RECIPE_PROMPT_MAX_LENGTH = 8000;

export const sparkRecipeSchema = z
  .object({
    recipeId: z.string().trim().min(1),
    title: z.string().trim().min(1).max(SPARK_RECIPE_TITLE_MAX_LENGTH),
    prompt: z.string().trim().min(1).max(SPARK_RECIPE_PROMPT_MAX_LENGTH),
    /** Absent = use whatever model the workspace would use for a new chat. */
    modelSelection: modelSelectionSchema.optional(),
    /** Absent = the workspace default mode. "plan" is expressed through planEnabled at send time. */
    mode: submissionModeSchema.optional(),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict();

export type SparkRecipe = z.infer<typeof sparkRecipeSchema>;

/** Read-side tolerance: one bad entry written by a newer or older build must not break the whole list. */
export const sparkRecipeListSchema = z
  .array(z.unknown())
  .catch([])
  .transform((entries) =>
    entries.flatMap((entry) => {
      const parsed = sparkRecipeSchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    }),
  );
