import { readPluginUiStyleVariables } from "@/plugin-ui/hostPrimitives.js";
import { GEN_UI_STYLE_CONTEXT_KEY, genUiStyleVariablesSchema } from "@spark/shared/gen-ui";
import { McpUiHostStylesSchema } from "@modelcontextprotocol/ext-apps";

/** Gen UI uses body-level hierarchy and neutral-color controls; it does not override the standard token projection of third-party MCP Apps. */
export function readGenUiStyleContext() {
  const variables = readPluginUiStyleVariables();
  const root = getComputedStyle(document.documentElement);
  const size = Number.parseFloat(root.getPropertyValue("--ui-font-size")) || 14;
  const tokens = [
    "primary",
    "primary-foreground",
    "secondary",
    "foreground-subtlest",
    "card",
    "card-border",
    "input",
    "input-focused",
    "input-border",
    "input-border-hover",
    "input-border-focused",
    "hover",
    "selected",
    "border",
    "border-hover",
  ];
  // The standard MCP primary carries brand-emphasis semantics; Gen UI controls are projected separately and must not change charts and links along with them.
  const controls = Object.fromEntries(
    tokens.flatMap((token) => {
      const value = root.getPropertyValue(`--color-${token}`).trim();
      return value ? [[`--gen-ui-${token}`, value]] : [];
    }),
  );
  return {
    // The SDK strictly validates the enum keys of the standard variables; dedicated colors go through the existing extension context to avoid handshake failure.
    [GEN_UI_STYLE_CONTEXT_KEY]: genUiStyleVariablesSchema.parse(controls),
    styles: {
      variables: McpUiHostStylesSchema.shape.variables.unwrap().parse({
        ...variables,
        "--font-text-md-size": `${size}px`,
        "--font-text-sm-size": `${size - 2}px`,
        "--font-heading-xs-size": `${size}px`,
        "--font-heading-sm-size": `${size + 2}px`,
        "--font-heading-md-size": `${size + 4}px`,
      }),
    },
  };
}
