import type {
  CapabilityId,
  ExtensionCapabilityInput,
  ExtensionCapabilityOutput,
  ExtensionCapabilityTable,
} from "#src/extension-host/capabilities.js";

// The input and return of the call action on ctx.sessions (docs/plugins/extension-host.md section 17.9, type package /sessions entry).
// Derived from the capability table, the same type as the ctx members; nothing here needs changing when a session action is added.
// Session references use the session-control types directly: a reference that was read is passed unchanged to write actions (section 17.6).
export type {
  AppProjectRef,
  AppSessionRef,
  AppWorkspaceRef,
} from "@spark/session-control/contracts";

type SessionCallId = {
  [K in CapabilityId]: K extends `sessions.${string}`
    ? ExtensionCapabilityTable[K]["kind"] extends "call"
      ? K
      : never
    : never;
}[CapabilityId];

/** The call action names on `ctx.sessions`: 12 facade actions and `readRows`. */
export type SessionAction = SessionCallId extends `sessions.${infer A}` ? A : never;

/** Example: `SessionActionInput<"createSession">`. For actions carrying a request identity `requestId` is optional, and the extension process fills it in. */
export type SessionActionInput<A extends SessionAction> = ExtensionCapabilityInput<
  Extract<SessionCallId, `sessions.${A}`>
>;
export type SessionActionResult<A extends SessionAction> = ExtensionCapabilityOutput<
  Extract<SessionCallId, `sessions.${A}`>
>;
