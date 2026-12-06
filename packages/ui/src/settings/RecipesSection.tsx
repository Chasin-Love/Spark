/**
 * Settings > Recipes (idea 6, v125): saved one-click starters. A recipe keeps a title, a prompt and
 * an optional model/mode; Start leaves Settings, opens a new chat in the current workspace and sends
 * the saved prompt as the first message through the normal composer path. Unlike Automations there is
 * no schedule and no background run. Recipes live on AppSettings.recipes (see shared recipe-types.ts).
 * English-only UI per project rule; delete always asks first; a broken saved model warns and keeps
 * the prompt in the input box instead of sending.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  getSparkAgentModeSelectOptions,
  SPARK_AGENT_PROVIDER,
  SPARK_RECIPE_PROMPT_MAX_LENGTH,
  SPARK_RECIPE_TITLE_MAX_LENGTH,
  type SparkRecipe,
} from "@spark/shared";
import { completeNewModelSelection } from "@spark/provider";
import { BookOpen, Pencil, Play, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Textarea } from "@/components/ui/textarea.js";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { toast } from "@/components/ui/toast.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { useModelSelectionServiceView } from "@/hooks/useModelSelectionView.js";
import { buildAutomationModelSelectGroups } from "@/settings/automationAgentConfigOptions.js";
import { parseModelPickerValue } from "@/lib/sparkSessionProjection.js";
import { useConfirmDialogStore } from "@/store/confirmDialogStore.js";
import { useRecipeLaunchStore } from "@/store/recipeLaunchStore.js";
import { useSparkSessionStore } from "@/store/sparkSessionStore.js";
import type { CreateTaskRequest } from "@/app-shell/types.js";

/** Stable business ids for E2E; independent of the English labels. */
export const TID_RECIPES_SECTION = "spark-recipes-section";
export const TID_RECIPE_NEW = "spark-recipe-new";
export const TID_RECIPE_SAVE = "spark-recipe-save";
export const TID_RECIPE_START = "spark-recipe-start";
export const TID_RECIPE_EDIT = "spark-recipe-edit";
export const TID_RECIPE_DELETE = "spark-recipe-delete";

const RECIPE_MODEL_DEFAULT_VALUE = "__workspace_default__";
const RECIPE_MODE_DEFAULT_VALUE = "__workspace_default__";

interface RecipeFormState {
  title: string;
  prompt: string;
  modelValue: string;
  modeValue: string;
}

function emptyForm(): RecipeFormState {
  return { title: "", prompt: "", modelValue: RECIPE_MODEL_DEFAULT_VALUE, modeValue: RECIPE_MODE_DEFAULT_VALUE };
}

function formFromRecipe(recipe: SparkRecipe): RecipeFormState {
  return {
    title: recipe.title,
    prompt: recipe.prompt,
    modelValue: recipe.modelSelection
      ? `${recipe.modelSelection.providerId}/${recipe.modelSelection.modelId}`
      : RECIPE_MODEL_DEFAULT_VALUE,
    modeValue: recipe.mode ?? RECIPE_MODE_DEFAULT_VALUE,
  };
}

export function RecipesSection({
  workspacePath,
  workspaceIdentity,
  onCreateTask,
  onBack,
}: {
  workspacePath: string | null;
  workspaceIdentity?: string;
  onCreateTask?: (request?: CreateTaskRequest) => void;
  onBack?: () => void;
}) {
  const { settingService, modelSelectionService } = useBaseWorkspaceServices();
  const [recipes, setRecipes] = useState<SparkRecipe[] | null>(null);
  const [editing, setEditing] = useState<{ recipeId: string | null; form: RecipeFormState } | null>(
    null,
  );
  const [saving, setSaving] = useState(false);

  const modelSelectionRead = useModelSelectionServiceView(modelSelectionService);
  const modelSelectionView =
    modelSelectionRead.state.status === "ready" ? modelSelectionRead.state.view : null;
  const modelGroups = useMemo(() => {
    if (!modelSelectionView) return [];
    return buildAutomationModelSelectGroups({
      selectedProvider: SPARK_AGENT_PROVIDER,
      labels: {
        apiKeyLabel: "API key",
        codingPlanLabel: "Coding plan",
        startPlanLabel: "Start plan",
      },
      registrySelectionView: modelSelectionView,
    });
  }, [modelSelectionView]);
  const modeOptions = useMemo(() => getSparkAgentModeSelectOptions(), []);

  const reload = useCallback(async () => {
    try {
      const settings = await settingService.get();
      setRecipes(settings.recipes ?? []);
    } catch (error) {
      toast("Could not load recipes.");
      setRecipes([]);
    }
  }, [settingService]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const persist = useCallback(
    async (next: SparkRecipe[]) => {
      await settingService.update({ recipes: next });
      setRecipes(next);
    },
    [settingService],
  );

  const handleSave = useCallback(async () => {
    if (!editing || saving) return;
    const title = editing.form.title.trim();
    const prompt = editing.form.prompt.trim();
    if (!title || !prompt) {
      toast("A recipe needs both a title and a prompt.");
      return;
    }
    let modelSelection: SparkRecipe["modelSelection"];
    if (editing.form.modelValue !== RECIPE_MODEL_DEFAULT_VALUE) {
      if (!modelSelectionView) {
        toast("The model list is not loaded yet; try again in a moment.");
        return;
      }
      const parsed = parseModelPickerValue(editing.form.modelValue);
      const completed = parsed
        ? completeNewModelSelection(modelSelectionView, parsed)
        : undefined;
      if (!completed) {
        toast("That model is not available right now; pick another one or use the workspace default.");
        return;
      }
      modelSelection = completed;
    }
    const mode =
      editing.form.modeValue === RECIPE_MODE_DEFAULT_VALUE
        ? undefined
        : (editing.form.modeValue as SparkRecipe["mode"]);
    const now = Date.now();
    const current = recipes ?? [];
    let next: SparkRecipe[];
    if (editing.recipeId) {
      next = current.map((recipe) =>
        recipe.recipeId === editing.recipeId
          ? { ...recipe, title, prompt, ...(modelSelection ? { modelSelection } : { modelSelection: undefined }), ...(mode ? { mode } : { mode: undefined }), updatedAt: now }
          : recipe,
      );
    } else {
      next = [
        ...current,
        {
          recipeId: `recipe-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
          title,
          prompt,
          ...(modelSelection ? { modelSelection } : {}),
          ...(mode ? { mode } : {}),
          createdAt: now,
          updatedAt: now,
        },
      ];
    }
    setSaving(true);
    try {
      await persist(next);
      setEditing(null);
    } catch (error) {
      toast("Could not save the recipe; nothing was changed.");
    } finally {
      setSaving(false);
    }
  }, [editing, saving, modelSelectionView, persist, recipes]);

  const handleDelete = useCallback(
    async (recipe: SparkRecipe) => {
      const confirmed = await useConfirmDialogStore.getState().requestConfirmation({
        title: `Delete recipe "${recipe.title}"?`,
        description: "Only the saved recipe is removed. Your chats and files are not touched.",
        confirmLabel: "Delete",
      });
      if (!confirmed) return;
      try {
        await persist((recipes ?? []).filter((entry) => entry.recipeId !== recipe.recipeId));
      } catch (error) {
        toast("Could not delete the recipe; nothing was changed.");
      }
    },
    [persist, recipes],
  );

  const handleStart = useCallback(
    (recipe: SparkRecipe) => {
      if (!onCreateTask || !workspacePath) {
        toast("Open a project first, then start the recipe.");
        return;
      }
      const draftFocusVersionAtRequest = Number(
        useSparkSessionStore.getState().getWorkspaceState(workspacePath, workspaceIdentity)
          .draftFocusVersion ?? 0,
      );
      useRecipeLaunchStore.getState().requestRecipeLaunch({
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
        prompt: recipe.prompt,
        ...(recipe.modelSelection ? { modelSelection: recipe.modelSelection } : {}),
        ...(recipe.mode ? { mode: recipe.mode } : {}),
        draftFocusVersionAtRequest,
        requestedAt: Date.now(),
      });
      // Leave Settings first so the new draft is visible (same order as the plugin "Try it" path).
      onBack?.();
      onCreateTask({ initialPrompt: recipe.prompt });
    },
    [onCreateTask, onBack, workspacePath, workspaceIdentity],
  );

  const modelNameByValue = useMemo(() => {
    const map = new Map<string, string>();
    for (const group of modelGroups) {
      for (const item of group.items) map.set(item.value, item.name);
    }
    return map;
  }, [modelGroups]);

  const describeRecipeConfig = useCallback(
    (recipe: SparkRecipe): string => {
      const model = recipe.modelSelection
        ? (modelNameByValue.get(
            `${recipe.modelSelection.providerId}/${recipe.modelSelection.modelId}`,
          ) ?? `${recipe.modelSelection.providerId}/${recipe.modelSelection.modelId}`)
        : "workspace default";
      const mode = recipe.mode
        ? (modeOptions.find((option: { value: string; name: string }) => option.value === recipe.mode)?.name ?? recipe.mode)
        : "workspace default";
      return `Model: ${model} · Mode: ${mode}`;
    },
    [modelNameByValue, modeOptions],
  );

  if (editing) {
    return (
      <section data-testid={TID_RECIPES_SECTION} className="space-y-4">
        <header className="space-y-1">
          <h2 className="text-base font-semibold text-foreground">
            {editing.recipeId ? "Edit recipe" : "New recipe"}
          </h2>
          <p className="text-sm text-muted-foreground">
            Start opens a new chat and sends the prompt as the first message.
          </p>
        </header>
        <div className="space-y-3">
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground" htmlFor="spark-recipe-title">
              Title
            </label>
            <Input
              id="spark-recipe-title"
              value={editing.form.title}
              maxLength={SPARK_RECIPE_TITLE_MAX_LENGTH}
              placeholder="For example: Weekly code review"
              onChange={(event) =>
                setEditing((current) =>
                  current ? { ...current, form: { ...current.form, title: event.target.value } } : current,
                )
              }
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground" htmlFor="spark-recipe-prompt">
              Prompt (sent as the first message)
            </label>
            <Textarea
              id="spark-recipe-prompt"
              value={editing.form.prompt}
              maxLength={SPARK_RECIPE_PROMPT_MAX_LENGTH}
              rows={5}
              placeholder="What should the agent do when this recipe starts?"
              onChange={(event) =>
                setEditing((current) =>
                  current ? { ...current, form: { ...current.form, prompt: event.target.value } } : current,
                )
              }
            />
          </div>
          <div className="flex flex-wrap gap-3">
            <div className="min-w-48 flex-1 space-y-1">
              <label className="text-xs text-muted-foreground">Model (optional)</label>
              <Select
                value={editing.form.modelValue}
                onValueChange={(value) =>
                  setEditing((current) =>
                    current ? { ...current, form: { ...current.form, modelValue: value } } : current,
                  )
                }
                disabled={modelSelectionRead.state.status !== "ready"}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Workspace default" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={RECIPE_MODEL_DEFAULT_VALUE}>Workspace default</SelectItem>
                  {modelGroups.map((group) => (
                    <SelectGroup key={group.key}>
                      <SelectLabel>{group.label}</SelectLabel>
                      {group.items.map((item) => (
                        <SelectItem key={item.key} value={item.value}>
                          {item.name}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="min-w-48 flex-1 space-y-1">
              <label className="text-xs text-muted-foreground">Mode (optional)</label>
              <Select
                value={editing.form.modeValue}
                onValueChange={(value) =>
                  setEditing((current) =>
                    current ? { ...current, form: { ...current.form, modeValue: value } } : current,
                  )
                }
              >
                <SelectTrigger>
                  <SelectValue placeholder="Workspace default" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={RECIPE_MODE_DEFAULT_VALUE}>Workspace default</SelectItem>
                  {modeOptions.map((option: { value: string; name: string }) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button type="button" data-testid={TID_RECIPE_SAVE} disabled={saving} onClick={() => void handleSave()}>
              Save recipe
            </Button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section data-testid={TID_RECIPES_SECTION} className="space-y-4">
      <header className="space-y-1">
        <h2 className="text-base font-semibold text-foreground">Recipes</h2>
        <p className="text-sm text-muted-foreground">
          Saved one-click starters. Start opens a new chat and sends the saved prompt with the saved
          model and mode.
        </p>
      </header>
      {recipes === null ? (
        <p className="text-sm text-muted-foreground">Loading...</p>
      ) : recipes.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border p-6 text-center">
          <BookOpen className="mx-auto mb-2 size-5 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">
            No recipes yet. Save a prompt you use often and start it in one click.
          </p>
        </div>
      ) : (
        <ul className="space-y-2">
          {recipes.map((recipe) => (
            <li
              key={recipe.recipeId}
              className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card/40 p-3"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">{recipe.title}</p>
                <p className="truncate text-xs text-muted-foreground">"{recipe.prompt}"</p>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {describeRecipeConfig(recipe)}
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                <Button
                  type="button"
                  size="sm"
                  data-testid={TID_RECIPE_START}
                  onClick={() => handleStart(recipe)}
                >
                  <Play className="size-3.5" />
                  Start
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  data-testid={TID_RECIPE_EDIT}
                  onClick={() => setEditing({ recipeId: recipe.recipeId, form: formFromRecipe(recipe) })}
                >
                  <Pencil className="size-3.5" />
                  Edit
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid={TID_RECIPE_DELETE}
                  onClick={() => void handleDelete(recipe)}
                >
                  <Trash2 className="size-3.5" />
                  Delete
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <Button
        type="button"
        variant="secondary"
        data-testid={TID_RECIPE_NEW}
        onClick={() => setEditing({ recipeId: null, form: emptyForm() })}
      >
        <Plus className="size-4" />
        New recipe
      </Button>
      <p className="text-xs text-muted-foreground">
        Delete always asks first. Starting a recipe never touches your other chats.
      </p>
    </section>
  );
}
