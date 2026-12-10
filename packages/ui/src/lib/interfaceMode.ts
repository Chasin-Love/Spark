export type InterfaceMode = "office" | "coding";

export const INTERFACE_MODE_STORAGE_KEY = "spark-interface-mode";

export function normalizeInterfaceMode(value: unknown): InterfaceMode {
  // localStorage (spark-interface-mode) may still hold the pre-rename values "general"/"concise",
  // and they must be mapped to the new name office, otherwise these existing users would be normalized into coding after upgrading, silently losing their choice.
  return value === "office" || value === "general" || value === "concise" ? "office" : "coding";
}
