/**
 * A plugin id looks like `<name>@<marketplace>`; only the name part is shown to the user. A pure function, shared by the source label and the confirmation box.
 */
export function formatPluginDisplayName(pluginId: string): string {
  const at = pluginId.indexOf("@");
  const name = at > 0 ? pluginId.slice(0, at) : pluginId;
  return name.trim() || pluginId;
}
