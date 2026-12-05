import type { SparkProvider } from "@spark/shared";

export const SPARK_MODE_OPTION_LABEL_IDS: Record<SparkProvider, Record<string, string>> = {
  glm: {
    default: "mode.label.glm.default",
    build: "mode.label.glm.build",
    edit: "mode.label.glm.edit",
    plan: "mode.label.glm.plan",
    yolo: "mode.label.glm.yolo",
    guarded: "mode.label.glm.guarded",
  },
};

export const SPARK_MODE_OPTION_DESCRIPTION_IDS: Record<SparkProvider, Record<string, string>> = {
  glm: {
    default: "mode.description.glm.default",
    build: "mode.description.glm.build",
    edit: "mode.description.glm.edit",
    plan: "mode.description.glm.plan",
    yolo: "mode.description.glm.yolo",
    guarded: "mode.description.glm.guarded",
  },
};

/** The approval box and the input box share the permission colors; light/dark themes are decided by semantic tokens. */
export function modeTriggerColor(mode: string) {
  if (mode === "guarded") return "text-icon-blue hover:text-icon-blue aria-expanded:text-icon-blue";
  if (mode === "yolo") return "text-warning hover:text-warning";
  return undefined;
}
