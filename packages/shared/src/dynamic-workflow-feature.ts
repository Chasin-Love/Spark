// ============================================================
// Dynamic Workflow gray release: the value domain of the server feature key and the client snapshot
// ============================================================
// The server `/api/v1/client/configs` pushes `data.configs.dynamicWorkflow.mode`.

// Here only the value domain, normalization and snapshot shape shared by the three ends (Host services, Desktop main, UI) are placed;
// reading the remote, overriding and pushing down are all in their own owners, and no requests are made in the shared layer.

export const DYNAMIC_WORKFLOW_MODES = ["disabled", "onDemand", "alwaysOn"] as const;
export type DynamicWorkflowMode = (typeof DYNAMIC_WORKFLOW_MODES)[number];

/**
 * The environment variable for local override. The semantics are in three layers by build tier, and Desktop main **rewrites or deletes** it before forking the Host
 * (buildHostProcessEnv in desktopRuntimeEnv.ts), and the Host only consumes it and no longer distinguishes the source:
 *   - unpackaged dev: pass through the legal value in the developer's shell;
 *   - packaged preview: fixed to write `alwaysOn`, ignoring the shell;
 *   - packaged production: delete the inherited value, and never write.
 * A Web/server Host without main reads the process environment directly (ops/developer settings).
 */
export const SPARK_DYNAMIC_WORKFLOW_MODE_ENV = "SPARK_DYNAMIC_WORKFLOW_MODE";

/**
 * The value when the server **responds successfully** but does not push this key, or the value is invalid: disabled.
 * The server withdrawing the key is equivalent to turning off the gray release, and the old snapshot must not be reused. A request failure does not go here, see the next constant.
 */
export const DEFAULT_DYNAMIC_WORKFLOW_MODE: DynamicWorkflowMode = "disabled";

/**
 * The 'offer' when the gray release config **request fails** (network down, endpoint error, a remote device cannot reach the server, a read throws): onDemand.
 * Why it is distinguished from a missing key: a request failure cannot show the server's intent, and in the past it was always handled as disabled,
 * so an offline-started Host would have no workflow entry until restart; the feature is now fully available, and the entry should be kept even when it cannot be read.
 * Why onDemand rather than alwaysOn: alwaysOn makes every new session register ten workflow tools on its first turn,
 * which takes too much context; with onDemand the entries (the + menu, the / panel, the automation page, Resume) are all there, and the model tool surface is deferred until
 * `/workflow`, Resume, or restoring a session that carries a workflow registers them (launch.md 'On demand: activation').
 * Only one successful response can turn the default off. The user's choice and the local override still take effect on top of it.
 */
export const DYNAMIC_WORKFLOW_MODE_ON_FETCH_FAILURE: DynamicWorkflowMode = "onDemand";

export function normalizeDynamicWorkflowMode(value: unknown): DynamicWorkflowMode | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return (DYNAMIC_WORKFLOW_MODES as readonly string[]).includes(trimmed)
    ? (trimmed as DynamicWorkflowMode)
    : undefined;
}

/**
 * The folding of 'whether the feature is offered': `onDemand` and `alwaysOn` are both on -- `/workflow` in the catalog, skills,
 * the workflow tab of the automation page and the Resume entry are present in both modes. The two differ only in the registration timing of the model tool surface
 * (launch.md 'On demand: activation'), which the CLI side decides by the mode itself, and this place does not take part.
 */
export function isDynamicWorkflowModeEnabled(mode: DynamicWorkflowMode): boolean {
  return mode !== "disabled";
}

/** The source of the snapshot: for observation, and the UI and logs use it to tell 'server off' from 'local override'. It describes only where the 'offer' comes from. */
export type DynamicWorkflowClientConfigSource = "remote" | "override" | "default";

/**
 * The gray release snapshot (launch.md 'Gray release' and 'The user's choice'). Two layers:
 *   - offer: the server key or local override decides which mode is the default, recorded in `offeredMode` (disabled is also just a default value);
 *   - effective: the user's explicit choice in settings always replaces the offered mode, recorded in `mode` / `enabled`.
 * Old consumers read `mode` / `enabled` to get the effective value; the settings page reads `offeredMode` to decide the 'Default' label.
 */
export interface DynamicWorkflowClientConfig {
  /** The effective mode: the user's choice when there is one, otherwise equal to offeredMode. */
  readonly mode: DynamicWorkflowMode;
  /** Equal to isDynamicWorkflowModeEnabled(mode); kept as a separate field so each consumer does not write the folding rule again. */
  readonly enabled: boolean;
  readonly source: DynamicWorkflowClientConfigSource;
  /** The mode offered by the server (or local override): the effective mode when the user has not chosen, and also the settings page's 'Default' option. */
  readonly offeredMode: DynamicWorkflowMode;
  /** The user's choice actually in effect; absent means following the offered mode (not chosen or an invalid value). */
  readonly userMode?: DynamicWorkflowMode;
}

export function createDynamicWorkflowClientConfig(
  offeredMode: DynamicWorkflowMode,
  source: DynamicWorkflowClientConfigSource,
): DynamicWorkflowClientConfig {
  return {
    mode: offeredMode,
    enabled: isDynamicWorkflowModeEnabled(offeredMode),
    source,
    offeredMode,
  };
}

/**
 * Read the default mode the server offers in the snapshot (independent of the user's choice); the settings row and the hub's 'Workflow settings' appear only when it can be read.
 * disabled is also a legal default: the row still appears then, and the 'Default' label lands on 'Off'.
 *
 * The snapshot may come from an old Host without offeredMode (a new UI -- for example the phone remote bundle -- connecting to an old desktop). An old Host does not recognize
 * the user's choice, and showing the settings row would only write the choice into a setting that does not take effect, so an absent or unreadable offeredMode returns undefined:
 * only a Host that recognizes the user's choice will write this field.
 */
export function readDynamicWorkflowOfferedMode(
  config: DynamicWorkflowClientConfig,
): DynamicWorkflowMode | undefined {
  return normalizeDynamicWorkflowMode(config.offeredMode);
}

/**
 * The only implementation of the rule 'the server gives the default, and the user's choice always takes effect' (launch.md 'The user's choice'):
 *   - a legal user choice replaces the offered mode, even when the offer is disabled -- the feature is now at full rollout, and the server decides only the default value;
 *   - an absent or invalid value (an old file, a new value written by a future version) is handled as following the offered mode.
 * Derived only from `offeredMode`, so applying again to a snapshot that already had a choice applied is an overwrite and not an overlay: what the Host latches is the offer,
 * and each use re-applies with the latest choice.
 */
export function applyDynamicWorkflowUserMode(
  config: DynamicWorkflowClientConfig,
  userMode: unknown,
): DynamicWorkflowClientConfig {
  const offer = createDynamicWorkflowClientConfig(config.offeredMode, config.source);
  const choice = normalizeDynamicWorkflowMode(userMode);
  if (!choice) return offer;
  return {
    ...offer,
    mode: choice,
    enabled: isDynamicWorkflowModeEnabled(choice),
    userMode: choice,
  };
}

/**
 * Pure function: fold the remote envelope's `configs.dynamicWorkflow` and the local override environment variable into the 'offer', then apply the user's choice.
 * Offer priority: override > legal remote value > default. A remote success that **does not push** the key is also treated as disabled --
 * the server withdrawing the key is equivalent to turning off, and the old snapshot must not be reused (the same ruling as desktopContextPromptRollout).
 */
export function resolveDynamicWorkflowClientConfig(input: {
  remote: unknown;
  env?: Record<string, string | undefined>;
  userMode?: unknown;
}): DynamicWorkflowClientConfig {
  return applyDynamicWorkflowUserMode(resolveDynamicWorkflowOffer(input), input.userMode);
}

function resolveDynamicWorkflowOffer(input: {
  remote: unknown;
  env?: Record<string, string | undefined>;
}): DynamicWorkflowClientConfig {
  const override = normalizeDynamicWorkflowMode(input.env?.[SPARK_DYNAMIC_WORKFLOW_MODE_ENV]);
  if (override) return createDynamicWorkflowClientConfig(override, "override");
  const remoteMode = normalizeDynamicWorkflowMode(
    typeof input.remote === "object" && input.remote !== null
      ? (input.remote as { mode?: unknown }).mode
      : undefined,
  );
  if (remoteMode) return createDynamicWorkflowClientConfig(remoteMode, "remote");
  return createDynamicWorkflowClientConfig(DEFAULT_DYNAMIC_WORKFLOW_MODE, "default");
}
