export type AutomationEditDirtyField =
  | "title"
  | "prompt"
  | "schedule"
  | "mode"
  | "thoughtLevel"
  | "model";

export type AutomationEditFieldSignatures = Record<AutomationEditDirtyField, string>;

/** Compare only the fields the user actually operated on, to avoid misjudging system normalization after form initialization as a modification. */
export function resolveChangedAutomationEditFields(params: {
  touchedFields: ReadonlySet<AutomationEditDirtyField>;
  current: AutomationEditFieldSignatures;
  baseline: Partial<AutomationEditFieldSignatures>;
}): AutomationEditDirtyField[] {
  return [...params.touchedFields].filter(
    (field) =>
      params.baseline[field] !== undefined && params.current[field] !== params.baseline[field],
  );
}
