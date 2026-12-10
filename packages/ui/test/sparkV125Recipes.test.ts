import { describe, expect, it } from "vitest";
import {
  SPARK_RECIPE_PROMPT_MAX_LENGTH,
  SPARK_RECIPE_TITLE_MAX_LENGTH,
  sparkRecipeListSchema,
  sparkRecipeSchema,
} from "@spark/shared";
import { useRecipeLaunchStore } from "@/store/recipeLaunchStore.js";

const validRecipe = {
  recipeId: "recipe-abc123",
  title: "Weekly code review",
  prompt: "Review this week's changes for bugs and list findings by severity.",
  createdAt: 1700000000000,
  updatedAt: 1700000000000,
};

describe("v125 idea 6: recipe schema", () => {
  it("accepts a minimal recipe without model and mode", () => {
    const parsed = sparkRecipeSchema.safeParse(validRecipe);
    expect(parsed.success).toBe(true);
    expect(parsed.data?.modelSelection).toBeUndefined();
    expect(parsed.data?.mode).toBeUndefined();
  });

  it("accepts a full recipe with model selection and mode", () => {
    const parsed = sparkRecipeSchema.safeParse({
      ...validRecipe,
      modelSelection: { providerId: "glm", modelId: "glm-4.6" },
      mode: "plan",
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.mode).toBe("plan");
  });

  it("rejects empty title or prompt, overlong fields and unknown modes", () => {
    expect(sparkRecipeSchema.safeParse({ ...validRecipe, title: "" }).success).toBe(false);
    expect(sparkRecipeSchema.safeParse({ ...validRecipe, prompt: "  " }).success).toBe(false);
    expect(
      sparkRecipeSchema.safeParse({
        ...validRecipe,
        title: "x".repeat(SPARK_RECIPE_TITLE_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(
      sparkRecipeSchema.safeParse({
        ...validRecipe,
        prompt: "x".repeat(SPARK_RECIPE_PROMPT_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(sparkRecipeSchema.safeParse({ ...validRecipe, mode: "yolo-plus" }).success).toBe(false);
  });

  it("list schema drops one bad entry instead of breaking the whole list", () => {
    const parsed = sparkRecipeListSchema.parse([
      validRecipe,
      { recipeId: "", title: "broken" },
      "garbage",
      { ...validRecipe, recipeId: "recipe-def456", title: "Second" },
    ]);
    expect(parsed.map((entry) => entry.recipeId)).toEqual(["recipe-abc123", "recipe-def456"]);
  });

  it("list schema tolerates a non-array stored value", () => {
    expect(sparkRecipeListSchema.parse(undefined)).toEqual([]);
  });
});

describe("v125 idea 6: recipe launch handoff", () => {
  it("stores one pending launch and clears it on consume", () => {
    const store = useRecipeLaunchStore.getState();
    store.requestRecipeLaunch({
      workspacePath: "/tmp/project",
      prompt: "hello",
      draftFocusVersionAtRequest: 3,
      requestedAt: Date.now(),
    });
    const pending = useRecipeLaunchStore.getState().pendingLaunch;
    expect(pending?.prompt).toBe("hello");
    expect(pending?.draftFocusVersionAtRequest).toBe(3);
    useRecipeLaunchStore.getState().clearRecipeLaunch();
    expect(useRecipeLaunchStore.getState().pendingLaunch).toBeNull();
  });

  it("a second Start replaces the first pending launch", () => {
    useRecipeLaunchStore.getState().requestRecipeLaunch({
      workspacePath: "/tmp/project",
      prompt: "first",
      draftFocusVersionAtRequest: 1,
      requestedAt: Date.now(),
    });
    useRecipeLaunchStore.getState().requestRecipeLaunch({
      workspacePath: "/tmp/project",
      prompt: "second",
      draftFocusVersionAtRequest: 2,
      requestedAt: Date.now(),
    });
    expect(useRecipeLaunchStore.getState().pendingLaunch?.prompt).toBe("second");
    useRecipeLaunchStore.getState().clearRecipeLaunch();
  });
});
