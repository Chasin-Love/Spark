import { z } from "zod";
import { extensionGrantSchema, extensionProtocolsSchema } from "#src/extension-host/grants.js";

// The plugin manifest `extension` key (docs/plugins/extension-host.md section 5). Slot entries are in the manifest top-level `slots` (section 16.2),
// see manifestSlots.ts; both are validated by the Window Host when reading the manifest (section 16.1).

/**
 * The version of the extension API, not the App version. The manifest engines.zcode judges compatibility by it.
 * 1.1.0 (P3a): manifest `grants` / `protocols`, the four reads of the `sessions.*` capabilities, subscriptions with input, new error codes.
 * 1.2.0 (P3b + P4): session read connection (list, session state, rows, readRows); subscriptions can carry onError, and admission and backend errors reach the extension;
 *   the host capabilities dot and GitLab need (section 18.1: app-scope views, dataPath, models.list, navigation badge, grants.request, system notifications).
 * 1.3.0 (P3c): the eight write actions of the session facade (requestId is optional for actions with a request identity, and the extension process fills it in); sendToSession can carry model.
 * 1.4.0 (P3e): sessions in plugin projects can have approvals and questions answered and permission mode switched by the plugin (onDidChangeInteractions,
 *   resolveInteraction, setPermissionMode); createSession can carry mode; tier sessions.fullAccess (full access).
 */
export const EXTENSION_API_VERSION = "1.4.0";

/** The various ids in the manifest: lowercase letters, digits, `.`, `_`, `-`. The global id is `<pluginId>/<id>`. */
export const extensionLocalIdSchema = z
  .string()
  .regex(/^[a-z0-9._-]{1,64}$/, "id must use lowercase letters, digits, '.', '_' or '-'");

export const localizedTextSchema = z.union([
  z.string().min(1).max(80),
  z
    .record(z.string().min(2).max(16), z.string().min(1).max(80))
    .refine((value) => Object.keys(value).length > 0, "title map must not be empty"),
]);
export type LocalizedText = z.infer<typeof localizedTextSchema>;

/** A Lucide icon name (kebab-case). The shell renders only icons in the allowlist, and the rest show a generic plugin icon. */
export const extensionIconNameSchema = z.string().regex(/^[a-z0-9-]{1,48}$/, "invalid icon name");

const relativeMainSchema = z
  .string()
  .min(1)
  .refine(
    (value) =>
      !/^([a-zA-Z]:|[\\/])/.test(value) && !value.split(/[\\/]+/).some((part) => part === ".."),
    "main must be a path inside the plugin root",
  );

const activationEventSchema = z
  .string()
  .regex(
    /^(onAvailable|onCommand:[a-z0-9._-]{1,64}|onView:[a-z0-9._-]{1,64})$/,
    "unknown activation event",
  );

const commandSchema = z.strictObject({ id: extensionLocalIdSchema, title: localizedTextSchema });
/** The view scope declaration (section 18.1 H5): only "app"; when omitted it follows the sidebar target (session or workspace). */
export const extensionViewScopeSchema = z.literal("app");
export type ExtensionViewScope = z.infer<typeof extensionViewScopeSchema>;

const viewSchema = z.strictObject({
  id: extensionLocalIdSchema,
  title: localizedTextSchema,
  icon: extensionIconNameSchema.optional(),
  scope: extensionViewScopeSchema.optional(),
});

const ENGINE_RANGE_PATTERN = /^(\^)?(\d+)\.(\d+)\.(\d+)$/;

const extensionEnginesSchema = z.strictObject({
  zcode: z.string().regex(ENGINE_RANGE_PATTERN, "engines.zcode must be ^x.y.z or x.y.z"),
});

/** Step one: reads only engines.zcode, and lets the other fields pass as is. */
const extensionEnginesProbeSchema = z.object({
  engines: z.object({
    zcode: z.string().regex(ENGINE_RANGE_PATTERN, "engines.zcode must be ^x.y.z or x.y.z"),
  }),
});

/** Step two: after the version is compatible, validates the whole extension as a strict object. */
export const extensionManifestSchema = z
  .strictObject({
    engines: extensionEnginesSchema,
    main: relativeMainSchema.optional(),
    activationEvents: z.array(activationEventSchema).optional(),
    /** The tiers that need user authorization (section 17.7). For an undeclared tier, the corresponding capability reports not-declared. */
    grants: z.array(extensionGrantSchema).optional(),
    /** The protocol version by which the plugin reads session projections (section 17.6). */
    protocols: extensionProtocolsSchema.optional(),
    contributes: z
      .strictObject({
        commands: z.array(commandSchema).optional(),
        views: z.array(viewSchema).optional(),
      })
      .optional(),
  })
  .superRefine((manifest, ctx) => {
    const commands = new Set<string>();
    manifest.contributes?.commands?.forEach((command, index) => {
      if (commands.has(command.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["contributes", "commands", index, "id"],
          message: `duplicate command id: ${command.id}`,
        });
      }
      commands.add(command.id);
    });
    const views = new Set<string>();
    manifest.contributes?.views?.forEach((view, index) => {
      if (views.has(view.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["contributes", "views", index, "id"],
          message: `duplicate view id: ${view.id}`,
        });
      }
      views.add(view.id);
    });
    manifest.activationEvents?.forEach((event, index) => {
      const [kind, id] = event.split(":");
      const declared = kind === "onCommand" ? commands : kind === "onView" ? views : null;
      if (declared && id && !declared.has(id)) {
        ctx.addIssue({
          code: "custom",
          path: ["activationEvents", index],
          message: `activation event refers to an undeclared id: ${event}`,
        });
      }
    });
  });
export type ExtensionManifest = z.infer<typeof extensionManifestSchema>;

export type ExtensionManifestValidation =
  | { status: "ok"; manifest: ExtensionManifest }
  | { status: "invalid"; path: string; reason: string }
  | { status: "incompatible"; required: string; reason: string };

/**
 * Formats a zod path as a manifest field path, such as `extension.contributes.commands[0].titel`,
 * `slots["composer.status"][0].target.view`. root is the manifest top-level key.
 */
export function formatManifestPath(root: string, path: readonly PropertyKey[]): string {
  let out = root;
  for (const part of path) {
    if (typeof part === "number") out += `[${part}]`;
    else if (typeof part === "string" && /^[A-Za-z_$][\w$]*$/.test(part)) out += `.${part}`;
    else out += `[${JSON.stringify(String(part))}]`;
  }
  return out;
}

export function formatExtensionManifestPath(path: readonly PropertyKey[]): string {
  return formatManifestPath("extension", path);
}

/** Takes the first validation issue and formats it as `{ path, reason }`. root is the manifest top-level key. */
export function firstManifestIssue(
  error: z.ZodError,
  root: string,
): { path: string; reason: string } {
  // Unknown fields are reported first: a misspelled field (such as titel) also makes a required field missing, and pointing out the misspelled one first makes it easier to locate.
  const issue = error.issues.find((item) => item.code === "unrecognized_keys") ?? error.issues[0];
  if (!issue) return { path: root, reason: "invalid manifest" };
  // An unknown field must be given the path of the field itself, so authors can locate it directly.
  if (issue.code === "unrecognized_keys" && issue.keys[0]) {
    return {
      path: formatManifestPath(root, [...issue.path, issue.keys[0]]),
      reason: `unknown field: ${issue.keys[0]}`,
    };
  }
  return { path: formatManifestPath(root, issue.path), reason: issue.message };
}

function parseVersion(value: string): [number, number, number] | null {
  const match = ENGINE_RANGE_PATTERN.exec(value);
  if (!match) return null;
  return [Number(match[2]), Number(match[3]), Number(match[4])];
}

function compareVersions(a: [number, number, number], b: [number, number, number]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** Supports only `^x.y.z` and exact versions; the major version must match the host. */
export function isExtensionEngineCompatible(
  range: string,
  hostVersion: string = EXTENSION_API_VERSION,
): boolean {
  const required = parseVersion(range);
  const host = parseVersion(hostVersion);
  if (!required || !host) return false;
  if (!range.startsWith("^")) return compareVersions(required, host) === 0;
  if (required[0] !== host[0]) return false;
  // ^0.y.z matches only the same 0.y by semver.
  if (required[0] === 0 && required[1] !== host[1]) return false;
  return compareVersions(host, required) >= 0;
}

/**
 * Two-step validation:
 * 1. Reads only engines.zcode. Missing or malformed is judged invalid; an incompatible version is judged incompatible, and the other fields are not looked at.
 * 2. After the version is compatible, validates the whole extension as a strict object. An unknown field is judged invalid, with the field path.
 */
export function validateExtensionManifest(
  raw: unknown,
  hostVersion: string = EXTENSION_API_VERSION,
): ExtensionManifestValidation {
  const engines = extensionEnginesProbeSchema.safeParse(raw);
  if (!engines.success) {
    return { status: "invalid", ...firstManifestIssue(engines.error, "extension") };
  }
  const required = engines.data.engines.zcode;
  if (!isExtensionEngineCompatible(required, hostVersion)) {
    return {
      status: "incompatible",
      required,
      reason: `requires extension API ${required}, host provides ${hostVersion}`,
    };
  }
  const manifest = extensionManifestSchema.safeParse(raw);
  if (!manifest.success) {
    return { status: "invalid", ...firstManifestIssue(manifest.error, "extension") };
  }
  return { status: "ok", manifest: manifest.data };
}

/** Activation events: explicit declarations plus the onCommand of each command plus the onView of each view (the latter two are derived automatically from the manifest). */
export function resolveActivationEvents(manifest: ExtensionManifest): Set<string> {
  const events = new Set(manifest.activationEvents ?? []);
  for (const command of manifest.contributes?.commands ?? []) events.add(`onCommand:${command.id}`);
  for (const view of manifest.contributes?.views ?? []) events.add(`onView:${view.id}`);
  return events;
}

export function extensionGlobalId(pluginId: string, localId: string): string {
  return `${pluginId}/${localId}`;
}
