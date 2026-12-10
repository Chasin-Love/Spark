/**
 * Computer Use SDK: the model-visible \`cua\` object surface (the computer part only, not the browser).
 *
 * Design doc: forge-cua/docs/refactor-port-specs/2026-09-10-cua-sdk-v3-api.md
 *
 * Three principles (doc §1):
 *   R1 Same name, same signature: the names of public methods, positional argument order, option key names and return types stay frozen.
 *   R2 For capabilities outside the public surface, first ask whether they can be deleted; what stays may appear only in optional option keys, trailing optional parameters,
 *      or the \`cua.computer\` escape hatch. The number of additional members on \`Target\` must be 0.
 *   R3 Safety semantics are only hidden and not deleted: state_id strong validation, exact frame grid, possibly_sent replay protection,
 *      controller lease and kill switch are all kept, turned into internal fields or typed errors.
 *
 * Two deliberate semantic choices (doc §5):
 *   1. Each \`js\` call of the node_repl Worker is brand new, and \`const app\` does not live to the next cell.
 *      stateId / frameId / the diff baseline are held by the shared host's runtime session, so in the next
 *      cell \`getApp\` is a rebind and not a re-observation.
 *   2. A failed action throws ComputerUseError carrying actionSent: an action cannot be made a plain Promise<void>,
 *      since that would lose the "may have been sent" information; this semantic is incident-driven and must be kept.
 *
 * Browser Use is not fused in: there are no browsers / getBrowser / createBrowserTab / getTab here;
 * \`State\` has no \`browsers\` key; \`Target\` is implemented only by App and shares no type with the browser's Tab.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";

const BRIDGE_SYMBOL = Symbol.for("forge.node-repl.computer-use-bridge");

/** The live tool surface (= \`cua.computer\`). The source of truth for the protocol layer is forge-cua/src/tools/manifest.ts.*/
const COMPUTER_METHOD_NAMES = Object.freeze([
  "list_apps",
  "list_windows",
  "get_app_state",
  "left_click",
  "scroll",
  "left_click_drag",
  "type",
  "set_value",
  "select_text",
  "key",
  "perform_action",
  "paste",
  "request_access",
  "stop_computer_control",
]);

/**
 * Platform-surface shrinking: some tools **do not exist** on some platforms. The source of truth is likewise TOOL_PLATFORM_EXCLUSIONS in forge-cua/src/tools/manifest.ts:
 * the other side registers no handler and this side does not attach it to \`cua.computer\`,
 * and the two sides must agree, otherwise the model sees a method that errors as soon as it is called, and goes on to guess at alternative forms.
 *
 * 2026-09-16: \`open_application\` was **deleted entirely** on the producer side (no longer just a darwin exclusion):
 * launching and activating are merged into get_app_state's transparent bring-up (see the notes in forge-cua/src/tools/manifest.ts),
 * and the model surface no longer has separate launch/activate primitives. So this table is empty for now:
 * it is kept because the "shrink by platform" mechanism itself is still needed, and the next platform-specific tool can just be added to it.
 */
const PLATFORM_EXCLUDED_METHODS = Object.freeze({});

/** Methods that change the UI. Success is void and failure throws; this set decides the possibly_sent judgment path.*/
const MUTATING_METHODS = new Set([
  "left_click",
  "scroll",
  "left_click_drag",
  "type",
  "set_value",
  "select_text",
  "key",
  "perform_action",
  "paste",
  "stop_computer_control",
]);

// ─────────────────────────────────────────────────────────── errors

/** broker error code → SDK error code. An unknown code maps to INTERNAL, and never silently succeeds.*/
const ERROR_CODE_BY_BROKER = Object.freeze({
  permission_denied: "PERMISSION_DENIED",
  not_authorized: "NOT_AUTHORIZED",
  launch_failed: "LAUNCH_FAILED",
  invalid_request: "INVALID_APP",
  element_unavailable: "ELEMENT_UNAVAILABLE",
  not_settable: "NOT_SETTABLE",
  not_selectable: "NOT_SELECTABLE",
  action_unavailable: "ACTION_UNAVAILABLE",
  foreground_required: "FOREGROUND_REQUIRED",
  controller_busy: "CONTROLLER_BUSY",
  broker_unavailable: "HELPER_UNAVAILABLE",
  version_mismatch: "VERSION_MISMATCH",
  stale_socket: "HELPER_UNAVAILABLE",
  timeout: "TIMEOUT",
  unimplemented: "ACTION_UNAVAILABLE",
  method_not_found: "INTERNAL",
  internal: "INTERNAL",
});

/** Only these codes require observing again before retrying the same action.*/
const REOBSERVE_CODES = new Set([
  "ELEMENT_UNAVAILABLE",
  "STALE_STATE",
  "STRUCTURED_STATE_UNAVAILABLE",
]);
const NEVER_RETRY_CODES = new Set([
  "CONTROLLER_BUSY",
  "CONTROL_STOPPED",
  "PERMISSION_DENIED",
  "NOT_AUTHORIZED",
  "VERSION_MISMATCH",
  "ACTION_UNAVAILABLE",
  "NOT_SETTABLE",
  "NOT_SELECTABLE",
]);

class ComputerUseError extends Error {
  constructor(message, { code, actionSent, dispatchStatus, details } = {}) {
    super(message);
    this.name = "ComputerUseError";
    this.code = code ?? "INTERNAL";
    // The default false is a **deliberate** conservative direction: set true only when the receipt explicitly says it was sent.
    // The opposite (default true) would make the model give up retrying an action that was never sent.
    this.actionSent = actionSent === true;
    if (dispatchStatus) this.dispatchStatus = dispatchStatus;
    this.details = Object.freeze({ ...(details ?? {}) });
    this.retry = this.actionSent
      ? "reobserve"
      : NEVER_RETRY_CODES.has(this.code)
        ? "never"
        : REOBSERVE_CODES.has(this.code)
          ? "reobserve"
          : "retry";
  }
}

function parseJsonRecord(text) {
  if (typeof text !== "string") return undefined;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Same as above, but without the exclusion array.
 *
 * Bug cause (2026-09-11, real device): the envelope of list_apps is a **bare JSON array**, while
 * inventory() parsed it with parseJsonRecord, and that function explicitly returns undefined for arrays,
 * so the \`else if (Array.isArray(parsed))\` right after it was a dead branch that could never be entered,
 * and listApps() always returned []. The model concluded from this that "the app list is empty and it may need to initialize / request permission first",
 * and wasted three cells. An empty array and "could not get the list" must be distinguishable here, so parsing has to be faithful.
 */
function parseJsonValue(text) {
  if (typeof text !== "string") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function textBlocks(result) {
  const content = Array.isArray(result?.content) ? result.content : [];
  return content
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text);
}

/** Dig the structured receipt out of the MCP envelope (top level, structuredContent or action_outcome).*/
function receiptOf(result) {
  const candidates = [];
  if (result && typeof result === "object") candidates.push(result);
  if (result?.structuredContent && typeof result.structuredContent === "object") {
    candidates.push(result.structuredContent);
  }
  for (const text of textBlocks(result)) {
    const parsed = parseJsonRecord(text);
    if (!parsed) continue;
    candidates.push(parsed);
    if (parsed.action_outcome && typeof parsed.action_outcome === "object") {
      candidates.push(parsed.action_outcome);
    }
  }
  const merged = {};
  for (const candidate of candidates) {
    for (const key of [
      "state_id",
      "frame_id",
      "action_sent",
      "dispatch_status",
      "state_sync_status",
      "code",
      "reason",
      "snapshot_mode",
      "base_state_id",
    ]) {
      if (merged[key] === undefined && candidate[key] !== undefined) {
        merged[key] = candidate[key];
      }
    }
  }
  return merged;
}

/**
 * The real location of frame_id: the official CUA puts it in the \`image_ref\` text block next to the image
 * (\`{"image_ref":{"frame_id":...}}\`), and not at the top level of the receipt. The SDK reads both places,
 * because image_ref is the carrier that issues the exact-grid contract.
 */
function frameIdOf(result) {
  const receipt = receiptOf(result);
  if (typeof receipt.frame_id === "string") return receipt.frame_id;
  for (const text of textBlocks(result)) {
    const parsed = parseJsonRecord(text);
    const id = parsed?.image_ref?.frame_id;
    if (typeof id === "string") return id;
  }
  return undefined;
}

function brokerErrorCodeOf(result) {
  for (const text of textBlocks(result)) {
    const parsed = parseJsonRecord(text);
    const code = parsed?.code ?? parsed?.error?.code;
    if (typeof code === "string") return code;
  }
  const receipt = receiptOf(result);
  return typeof receipt.code === "string" ? receipt.code : undefined;
}

function messageOf(result, fallback) {
  const texts = textBlocks(result);
  for (const text of texts) {
    const parsed = parseJsonRecord(text);
    if (typeof parsed?.message === "string" && parsed.message) return parsed.message;
  }
  const plain = texts.find((text) => text && !parseJsonRecord(text));
  return plain ?? texts[0] ?? fallback;
}

/**
 * Normalize a tool result into "success void / failure throws".
 *
 * The possibly_sent mapping is the only place here that needs care (doc §5.2): v1 made it
 * isError=false plus a text hint, which the model often missed; v3 makes it a reject with actionSent=true,
 * forcing the model to observe first and then decide, rather than blindly retrying a non-idempotent action that may already have landed.
 */
/**
 * The not-ready envelope of a Helper cold start.
 *
 * Bug cause (2026-09-11, real device): the Helper starts lazily: the first call triggers the bring-up, and at the same time the tool layer
 * returns a **non-error** result, with a single text block holding
 *   {kind:"CUA_NOT_READY", reasonCode:"broker_not_accepting", retryable:true,
 *    message:"...is starting up... Retry the same tool call after a brief wait."}
 * a machine-readable contract the producer designed on purpose (possibly_sent ⇒ retryable=false, never replayed;
 * marker in flight ⇒ retryable), precisely so that "the host does not have to parse error strings".
 *
 * But the SDK previously knew nothing about it: appStateOf picked only state_id/app/window/elements from the JSON,
 * the not-ready payload matched none of the keys, so the whole signal was dropped, and what the model received was
 * "missing state_id, elements, app, window". Add that every node_repl cell is a brand-new
 * Worker, so every attempt stopped at the same cold-start moment, and the model could never get past it (on the real device it went on to
 * request_access and used the shell to investigate the environment).
 */
const NOT_READY_KIND = "CUA_NOT_READY";
const NOT_READY_MAX_ATTEMPTS = 6;
const NOT_READY_BACKOFF_MS = [250, 500, 750, 1000, 1500];

function notReadyEnvelopeOf(result) {
  if (result?.isError === true) return undefined;
  for (const text of textBlocks(result)) {
    const parsed = parseJsonRecord(text);
    if (parsed?.kind === NOT_READY_KIND) return parsed;
  }
  return undefined;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function assertOk(methodName, result) {
  const receipt = receiptOf(result);
  const isError = result?.isError === true;
  const dispatch = receipt.dispatch_status;
  const actionSent = receipt.action_sent === true;
  if (!isError && dispatch !== "possibly_sent") return receipt;
  const brokerCode = brokerErrorCodeOf(result);
  const code = isError
    ? (ERROR_CODE_BY_BROKER[brokerCode] ?? "INTERNAL")
    : "TIMEOUT";
  throw new ComputerUseError(
    messageOf(result, `${methodName} failed`),
    {
      code,
      actionSent: actionSent || dispatch === "possibly_sent",
      dispatchStatus: dispatch,
      details: { method: methodName, ...(brokerCode ? { brokerCode } : {}) },
    },
  );
}

// ─────────────────────────────────────────────────────────── target binding

/**
 * number → element index, [x,y] → current grid pixel.
 *
 * The index is resolved against **that app's latest observation** (2026-09-12: actions have the shape
 * \`set_value({app, elementIndex, value})\`, the identity of an index is only app + index, and the wire carries no
 * credential for "which observation this index belongs to"). So only \`{type:"element", index}\` is sent here,
 * and the action's own app_ref states the scope; coordinates use the current frameId, and the model never needs to touch frame_id.
 *
 * An observation is still required first: without an observation there is no index to speak of, and automatically adding an observation would turn "the model thinks it clicks A,
 * but actually clicks B" into a silent error.
 */
function bindTarget(binding, target, what) {
  if (typeof target === "number") {
    if (!Number.isInteger(target) || target < 0) {
      throw new ComputerUseError(
        `${what} element index must be a non-negative integer (got ${target})`,
        { code: "INTERNAL" },
      );
    }
    if (!binding.stateId) {
      throw new ComputerUseError(
        // Bug cause (2026-09-12, real device): this used to splice binding.label into the code position:
        // \`Call await \${binding.label}.getAXState()\`. label is the **display name**, and when the model bound with
        // getApp({pid: 2697}) it is "2697", so what was given was \`await 2697.getAXState()\`,
        // code that is not even syntactically valid; binding a Chinese name (such as the Chinese word for "map") is the same: `await <name>.getAXState()`.
        // An error message should either give directly pasteable code or describe it in prose, and must not give a line of fake code.
        `${what} needs a fresh accessibility state before an element index can be resolved. ` +
          `Call getAXState() on the bound app first (the object getApp(...) returned), then act in the same cell.`,
        { code: "STALE_STATE", details: { need: "getAXState" } },
      );
    }
    return { type: "element", index: target };
  }
  if (Array.isArray(target) && target.length === 2) {
    const [x, y] = target;
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0) {
      throw new ComputerUseError(
        `${what} coordinate must be two non-negative integer pixels of the latest raster (got [${x}, ${y}])`,
        { code: "INTERNAL" },
      );
    }
    // No longer rejects when this cell has not taken a grid.
    //
    // The tool layer's coordinate target has always allowed omitting frame_id: the comment on \`CoordinateTarget.frame_id\` in schemas/parseTarget.ts
    // says "omitted targets bind inside the current
    // transport", and frame-pixel-resolver's \`bindFramePixelTarget\` has long had both explicit /
    // implicit paths, with implicit going through \`resolveLatestForAction()\` (binds that session's most recent actionable
    // grid). So "must be in the same cell as the screenshot" is only a restriction added by this one throw, and the broker side never needed it.
    //
    // The cost (real device 2026-09-14): every node_repl cell is a new Worker and the binding does not cross cells, so
    // every cell that wants to click a coordinate has to take a screenshot first. The model hits this error once before doing so, then adds a screenshot and starts over,
    // wasting a round. The model surface never needed the concept of a frame credential: a coordinate is "a pixel of the most recent app window screenshot",
    // and as long as the session is activated it can click directly.
    //
    // Safety is unchanged after loosening: an expired / replaced / non-actionable frame, and an app_ref that disagrees with the frame's
    // real owner (\`frame_dispatch_identity_mismatch\`), all still fail closed; when there has not been a single grid
    // the broker gives "no actionable frame is available in this transport".
    return binding.frameId
      ? { type: "coordinate", frame_id: binding.frameId, x, y }
      : { type: "coordinate", x, y };
  }
  throw new ComputerUseError(
    `${what} target must be an element index (number) or a raster pixel ([x, y])`,
    { code: "INTERNAL" },
  );
}

/**
 * Whether a string should be treated as a bundle id or a display name.
 *
 * Bug cause (2026-09-11, real device): the tool layer's \`app_ref\` treats **every bare string as a bundle_id**
 * (the transform in \`schemas/appRef.ts\`), so \`getApp("Notes")\` became
 * \`{bundle_id:"Notes"}\`: even when Notes was running and \`list_apps\` reported its \`name\` as
 * "Notes", it still said "the app is not running and cannot be launched in the background". And \`{name:"Notes"}\` works.
 * The model passed a display name as the SKILL instructed, and so hit this every time.
 *
 * The criterion for a bundle id: contains a dot, and has no spaces or slashes (\`com.apple.Notes\`). Everything else is a display name.
 * When it guesses wrong the caller retries once with the field swapped using {@link alternateAppRef}, so the criterion only affects the preferred order
 * and not whether it can succeed.
 */
function looksLikeBundleId(target) {
  return target.includes(".") && !/[\s/]/u.test(target);
}

function appRefFor(target, windowId) {
  const field = looksLikeBundleId(target) ? "bundle_id" : "name";
  return { [field]: target, ...(windowId === undefined ? {} : { window_id: windowId }) };
}

function alternateAppRef(target, windowId) {
  const field = looksLikeBundleId(target) ? "name" : "bundle_id";
  return { [field]: target, ...(windowId === undefined ? {} : { window_id: windowId }) };
}

/** The tool layer's "not running and cannot be launched in the background" is the signal of an app resolution failure, and not some other fault.*/
/**
 * Match only the semantic core "target app is not running", and not the second half of the sentence.
 *
 * Root cause (2026-09-15, the SparkArena batch of 151 cases): what was originally matched was
 * \`target app is not running and could not be launched\`, while the producer's wording had long since been changed to
 * `target app is not running, and no installed application matched the ...`
 * (forge-cua's nativeAxSource.ts). One comma plus a rewording meant the alternateAppRef fallback query below
 * **never ran even once**: in the batch the App-could-not-resolve error occurred 47 times / 23 cases, and the model sent a single name query and gave up.
 * The same kind as #29: a string written once in each of two repositories, where one side changes and the other does not know.
 *
 * The prefix is the semantic core of this error ("the target app is not running"), and the second half is the part that evolves with the actionable suggestion.
 * The sdk test on the z-code side pins that the producer's current wording must still be matched here.
 */
function isAppNotFound(result) {
  if (!result?.isError) return false;
  return textBlocks(result).some((text) =>
    /target app is not running/u.test(text),
  );
}

const DIRECTIONS = new Set(["up", "down", "left", "right", "u", "d", "l", "r"]);
const LONG_DIRECTION = { u: "up", d: "down", l: "left", r: "right" };
const MOUSE_BUTTONS = { left: "left", right: "right", middle: "middle", l: "left", r: "right", m: "middle" };

// ─────────────────────────────────────────────────────────── display

/**
 * Observation methods display their results themselves.
 *
 * v1 wrote this as a discipline in the SKILL ("every action cell must explicitly end with
 * nodeRepl.write(state.text)"), and when the model forgot, the whole observation was lost. The discipline belongs in the SDK.
 * \`{emit:false}\` is kept for cases where "you judge with code but do not want to pollute the context".
 */
function emitText(globals, text, options) {
  if (options?.emit === false) return;
  try {
    globals.nodeRepl?.write?.(text);
  } catch {
    // A display failure must not make the feature call fail.
  }
}

function isFrameAuthorityText(value) {
  const parsed = parseJsonRecord(value);
  return Boolean(
    parsed && Object.keys(parsed).length === 1 && Object.hasOwn(parsed, "image_ref"),
  );
}

/**
 * Images and frame authority go through the host's structured sink, and text goes through write.
 * A successful plain-text action produces no body at all: otherwise it would be joined with the observation result into two outputs.
 */
function projectToHost(globals, result, options) {
  const sink = globals.nodeRepl?.emitStructuredResult;
  if (typeof sink !== "function" || !result || !Array.isArray(result.content)) return;
  const raw = result.structuredContent;
  const structured = raw && typeof raw === "object" ? forDisplay(raw) : undefined;
  // The metadata used to stay only in structured fields, but the model also needs it when reading content, and it stays consistent with this screenshot.
  const metadataContent =
    options?.emit !== false && structured
      ? [{ type: "text", text: JSON.stringify(structured) }]
      : [];
  const media =
    options?.emit === false
      ? []
      : result.content.filter(
          (block) =>
            block?.type === "image" || (block?.type === "text" && isFrameAuthorityText(block.text)),
        );
  if (media.length > 0) {
    const { structuredContent: _raw, ...rest } = result;
    sink({
      ...rest,
      content: [...media, ...metadataContent],
      ...(structured ? { structuredContent: structured } : {}),
    });
    return;
  }
  if (result.isError === true) {
    sink(result);
    return;
  }
  const meta = result._meta && typeof result._meta === "object" ? result._meta : undefined;
  if (!meta && !structured) return;
  sink({
    content: metadataContent,
    ...(structured ? { structuredContent: structured } : {}),
    ...(meta ? { _meta: meta } : {}),
  });
}

/**
 * The structured payload handed to the host: with the full element table removed.
 *
 * Bug cause (2026-09-11, real device): the \`structuredContent\` of an observation result carried the element array of the whole AX tree,
 * the host attached it to the MCP result, and the agent then serialized it into the **model-visible** tool message.
 * Opening Notes (26 notes, 180+ elements) forced a single node_repl output of 140KB to be dumped to disk, and the model could only
 * go back and use the shell to grep its own tool result. And the element table is pure repetition for the model: it reads the tree text already rendered in the same
 * observation, and the structured view is used only inside the Worker by the SDK.
 *
 * The only consumer on the host side is the tool result display panel (core's result-display, 32KB cap),
 * so small fields that can identify the state are kept here, and only \`elements\` is replaced by a count and \`text\` is dropped (it is already in
 * content). Non-observation results (action receipts and the like) have no elements, and pass through as is.
 */
function forDisplay(structured) {
  if (!Array.isArray(structured.elements)) return structured;
  const { elements, text: _text, ...rest } = structured;
  return { ...rest, element_count: elements.length };
}

function imageBytesOf(result) {
  const content = Array.isArray(result?.content) ? result.content : [];
  const image = content.find((block) => block?.type === "image" && typeof block.data === "string");
  return image ? Uint8Array.from(Buffer.from(image.data, "base64")) : undefined;
}

/** The structured source of truth for AppState. A missing item fails closed, so the model does not get undefined and have to guess.*/
function appStateOf(methodName, result) {
  const structured =
    result?.structuredContent && typeof result.structuredContent === "object"
      ? result.structuredContent
      : {};
  const merged = { ...structured };
  for (const text of textBlocks(result)) {
    const parsed = parseJsonRecord(text);
    if (!parsed) continue;
    for (const key of ["state_id", "app", "window", "elements", "text", "snapshot_mode", "base_state_id"]) {
      if (merged[key] === undefined && parsed[key] !== undefined) merged[key] = parsed[key];
    }
  }
  if (merged.text === undefined) {
    const tree = textBlocks(result).find((text) => !parseJsonRecord(text));
    if (tree) merged.text = tree;
  }
  // Diagnostic (2026-09-11, real device): this used to say only "Re-run the bootstrap and observe again".
  // The model did as told twice, failed both times, then escalated to request_access and used the shell to investigate the environment, and afterwards
  // the transcript could not tell which field was missing, since only that sentence was left in the result. What is missing must be written into the message,
  // otherwise the same fault can neither self-heal nor be diagnosed.
  const missing = [
    typeof merged.state_id !== "string" ? "state_id" : null,
    Array.isArray(merged.elements) ? null : "elements",
    merged.app ? null : "app",
    merged.window ? null : "window",
  ].filter(Boolean);
  if (missing.length > 0) {
    throw new ComputerUseError(
      `${methodName} returned no usable accessibility state: missing ${missing.join(", ")}. ` +
        "A hidden app with no open window can produce this, and re-observing will not change it. " +
        "Check listApps() for the app's state, or ask the user to open a window. " +
        "Do not infer a state_id from prose.",
      { code: "STRUCTURED_STATE_UNAVAILABLE", details: { method: methodName, missing } },
    );
  }
  return merged;
}

/**
 * The **advisory text blocks** the producer attaches with an observation (\`[effect_evidence unchanged]\`,
 * \`[screenshot_blank]\` and so on), excluding the tree text itself.
 *
 * Root cause of the bug (2026-09-17, real device, session sess_8ec5bb22): for "AX accepted it but the UI is byte for byte
 * unchanged" the producer made a dedicated evidence bit independent of control type, delivered in the observation response as a separate text block. And
 * the node_repl chain dropped it entirely: \`getAXState()\` returns only \`state.text\` (= the tree),
 * \`emitText\` also writes only that part, and the non-media branch of \`projectToHost\` clears \`content\` to \`[]\`.
 * So the model had zero awareness of "clicked and nothing happened": in that session 3 coordinate clicks were all silently ineffective, the model could only rely on diffing two trees itself,
 * and ended up clicking the same dead path 3 times in a row.
 *
 * It is attached after the tree text and not opened as another channel: the model often writes \`{ emit: false }\` and filters itself, and attaching it to the return value
 * covers both paths. getAXStateAndScreenshot has long used the same approach (\`[screenshot unavailable: ...]\`).
 */
function advisoryTextOf(result, treeText) {
  const blocks = textBlocks(result).filter(
    (text) => text && text !== treeText && !parseJsonRecord(text) && !isFrameAuthorityText(text),
  );
  return blocks.length > 0 ? `\n${blocks.join("\n")}` : "";
}

// ─────────────────────────────────────────────────────────── first-use docs

// ─────────────────────────────────────────────────────────── Target

/**
 * The interaction surface shared by App / Window: the 12 public members of \`Target\`, with frozen signatures.
 * The number of additional members is 0 (zoom was deleted in review); Spark's additional capabilities appear only in the options bag.
 */
function createTarget(ctx, binding) {
  const { call, globals } = ctx;

  const observe = async (options, includeScreenshot, yieldsTree) => {
    // By default it takes a delta (the Helper's snapshot_mode), and when the whole tree is explicitly wanted it forwards \`disable_diffing\`,
    // which the tool layer then translates into the broker's \`force_full\`. The field name must match get_app_state's schema:
    // it is \`.strict()\`, and a key made up out of thin air makes every observation bounced back with unrecognized_keys
    // (this is exactly how it blew up on the real device on 2026-09-11).
    const args = { app_ref: binding.appRef, include_screenshot: includeScreenshot };
    // Invariant: a delta is allowed only when the baseline is a tree the model has **seen**.
    //
    // Root cause of the bug (2026-09-13, real device, session sess_04f97297): the Helper's diff baseline is
    // \`snapshotCache.get(pid, window)\`, "the previous capture of that pid+window", regardless of who initiated it or
    // whether the model saw it. And when getApp() binds it does one **full but not displayed** observation (identity resolution, window validation and
    // the index baseline all need it), and that capture became the baseline. So the model's first getAXState() was an increment against a tree it
    // had never seen: for Feishu with 930 elements it spat out only 8 lines of AXMenuItem enabled jitter, and the model could only
    // pass disableDiffing explicitly every time to get the whole tree. Every node_repl cell is a brand-new Worker and every cell
    // has to getApp again, so this is not an individual case of "the first observation" but happens in **every cell**.
    //
    // A screenshot-only observation likewise moves the Helper's baseline without giving tree text, so it clears treeSeen:
    // the rule is "after a screenshot-only observation, the whole tree must be fetched before relying on accessibility indexes again", and here the SDK enforces it instead of relying on the model to remember.
    if (yieldsTree === true && binding.treeSeen !== true) args.disable_diffing = true;
    if (options?.disableDiffing === true) args.disable_diffing = true;
    // yieldsTree=false (getScreenshot) gives no tree text: the comment on binding.treeSeen above already says
    // "it also cannot count itself as the baseline". The same reasoning holds for the producer-side displacement ledger: a tree not shown to the model
    // must not be counted as "seen by the model", otherwise the index displacement check becomes the current tree comparing against itself (measured by a probe on 2026-09-15).
    if (yieldsTree !== true) args.tree_shown_to_model = false;
    const result = await call("get_app_state", args, options);
    assertOk("get_app_state", result);
    const state = appStateOf("get_app_state", result);
    binding.stateId = state.state_id;
    binding.treeSeen = yieldsTree === true;
    const frameId = frameIdOf(result);
    if (typeof frameId === "string") binding.frameId = frameId;
    return { state, result };
  };

  const act = async (methodName, args) => {
    const result = await call(methodName, args);
    assertOk(methodName, result);
    // Here, after an action, it used to unconditionally do \`binding.stateId = undefined\`, forcing the next index resolution to observe again first.
    //
    // Why it was removed (2026-09-12):
    // 1. It clashed with our own documents. At the time the action example in the reference doc was click(42) followed by setValue(42),
    //    and this guard made that way of writing fail every time. On the real device the model wrote click(9); setValue(9, ...) exactly as the doc says,
    //    and was rejected, burning two cells for nothing (one to observe again, one to redo).
    // 2. The model surface does not need a freshness credential: set_value({app, elementIndex, value}) carries no
    //    stateId/stale/generation and the like; invalidation should be judged passively by the side that holds the native element:
    //    first try to re-fetch the element by its features, and report an error only when the re-fetch is ambiguous or fails.
    // 3. This guard has no information behind it: the SDK only knows "an action happened", and does not know whether the UI changed or whether that
    //    element is still there. What really knows is the Helper: the index was frozen into a native token at observation time,
    //    and when the element disappears it fails closed anyway.
    //
    // So the frozen mapping + Helper-side validation are kept, and the client no longer vetoes ahead of time.
  };

  return {
    async getAXState(options) {
      const { state, result } = await observe(options, false, true);
      // The producer's advisory blocks (effect_evidence / screenshot_blank) must travel with the tree,
      // otherwise this chain would drop them all; see the root cause comment of advisoryTextOf.
      const text = `${state.text}${advisoryTextOf(result, state.text)}`;
      emitText(globals, text, options);
      return text;
    },

    async getScreenshot(options) {
      // yieldsTree=false: a screenshot-only call gives no tree text, so it does not force the whole tree, and also cannot count itself as the baseline.
      const { state, result } = await observe(options, true, false);
      const bytes = imageBytesOf(result);
      if (!bytes) {
        throw new ComputerUseError(
          // Wording discipline (2026-09-11, real device): this used to say "raise the window and retry",
          // which directly taught the model to grab the user's focus: a background screenshot can be taken anyway (windows on a secondary display with negative coordinates were measured to work).
          //
          // The really common cause is that the app is hidden (Cmd+H): macOS does not render hidden windows, the Helper's before/after
          // surface fingerprints inevitably disagree, and the grid fails closed. Retrying then never succeeds, and if the model sees only
          // an uninformative "Screenshot unavailable" it goes in circles and escalates (historically it escalated into grabbing focus,
          // and later into request_access + shell investigation). So the reason the producer gave is carried along,
          // and point back to the AX path that actually works: accessibility of a hidden window is entirely unaffected.
          `Screenshot unavailable for ${binding.label}` +
            (state.non_actionable_reason ? ` (${state.non_actionable_reason})` : "") +
            (state.screenshot_blank ? " (the captured raster was blank)" : "") +
            ". The accessibility tree still works on a hidden or unrendered window: use " +
            "getAXState() and act on element indices. Do not activate the app; ask the user " +
            "to unhide the window if pixels are genuinely required.",
          { code: "ELEMENT_UNAVAILABLE", details: { app: binding.label } },
        );
      }
      return bytes;
    },

    async getAXStateAndScreenshot(options) {
      const { state, result } = await observe(options, true, true);
      const screenshot = imageBytesOf(result);
      // Silently dropping the image was the last defect of the same kind this round (it used to return {state} directly when screenshot===null,
      // without a word). On the real device the model inferred exactly from "no image received" that "the screenshot was not
      // sent back (the window is on a secondary display, with negative coordinates)" and then went to grab the user's focus: the information it got was zero,
      // so it could only guess. When pixels were requested but not obtained, it must say why, and whether retrying helps.
      const note =
        screenshot || !state.non_actionable_reason
          ? ""
          : `\n[screenshot unavailable: ${state.non_actionable_reason}]` +
            " A hidden or minimized window produces this persistently, so re-observing will not" +
            " help. The accessibility tree above is complete — act on element indices. Do not" +
            " activate the app.";
      const text = `${state.text}${advisoryTextOf(result, state.text)}`;
      emitText(globals, `${text}${note}`, options);
      return screenshot ? { state: text, screenshot } : { state: text };
    },

    async paste(text, options) {
      if (typeof text !== "string") {
        throw new ComputerUseError("paste requires text", { code: "INTERNAL" });
      }
      await act("paste", {
        app_ref: binding.appRef,
        text,
        format: options?.format ?? "text",
      });
    },

    async click(target, options) {
      const bound = bindTarget(binding, target, "click");
      const button = options?.mouseButton ? MOUSE_BUTTONS[options.mouseButton] : "left";
      if (!button) {
        throw new ComputerUseError(
          `click mouseButton must be left, right or middle (got ${options.mouseButton})`,
          { code: "INTERNAL" },
        );
      }
      await act("left_click", {
        target: bound,
        // Index scope: element targets no longer carry state_id, and app_ref says "which app's latest observation to resolve against".
        // Without it, indexes in a multi-app session would fall back to "the global most recent observation", which may belong to another app.
        app_ref: binding.appRef,
        mouse_button: button,
        click_count: options?.clickCount ?? 1,
        ...(options?.modifiers ? { modifiers: options.modifiers } : {}),
        ...(options?.strategy ? { strategy: options.strategy } : {}),
      });
    },

    async drag(from, to, options) {
      await act("left_click_drag", {
        from_target: bindTarget(binding, from, "drag from"),
        to: bindTarget(binding, to, "drag to"),
        app_ref: binding.appRef,
        ...(options?.modifiers ? { modifiers: options.modifiers } : {}),
        // Bug cause (2026-10-27): the doc DragOptions declared strategy, and the broker's drag
        // handler had long skipped the background intermediate level and gone to foreground SendInput when strategy==="event", but
        // until now the SDK passed through only modifiers: a caller explicitly choosing event was silently swallowed into auto, and foreground
        // dragging was unreachable from the SDK layer. It is now passed through in the same shape as click/pressKey/scroll.
        ...(options?.strategy ? { strategy: options.strategy } : {}),
      });
    },

    async pressKey(key, options) {
      if (typeof key !== "string" || !key.trim()) {
        throw new ComputerUseError("pressKey requires a key or chord", { code: "INTERNAL" });
      }
      await act("key", {
        text: normalizeKeyChord(key, ctx.platform),
        app_ref: binding.appRef,
        ...(options?.holdSeconds !== undefined ? { hold_seconds: options.holdSeconds } : {}),
        ...(options?.strategy ? { strategy: options.strategy } : {}),
      });
    },

    async scroll(target, direction, pages, options) {
      const dir = typeof direction === "string" ? direction.trim().toLowerCase() : "";
      if (!DIRECTIONS.has(dir)) {
        throw new ComputerUseError(
          `scroll direction must be up, down, left or right (got ${direction})`,
          { code: "INTERNAL" },
        );
      }
      await act("scroll", {
        target: bindTarget(binding, target, "scroll"),
        app_ref: binding.appRef,
        scroll_direction: LONG_DIRECTION[dir] ?? dir,
        scroll_amount: pages === undefined ? 1 : pages,
        ...(options?.strategy ? { strategy: options.strategy } : {}),
      });
    },

    async selectText(elementIndex, text, options) {
      const bound = bindTarget(binding, elementIndex, "selectText");
      // The signature matches by content (pass the text to select). The range is computed locally by the SDK on the **already observed element value**,
      // with no extra broker round trip: the value is right there in the structured result of the previous getAXState.
      const range = resolveTextRange(binding, elementIndex, text, options);
      await act("select_text", { target: bound, app_ref: binding.appRef, text_range: range });
    },

    async setValue(elementIndex, value) {
      if (typeof value !== "string") {
        throw new ComputerUseError("setValue requires a string value", { code: "INTERNAL" });
      }
      await act("set_value", {
        target: bindTarget(binding, elementIndex, "setValue"),
        app_ref: binding.appRef,
        value,
      });
    },

    async typeText(text) {
      if (typeof text !== "string") {
        throw new ComputerUseError("typeText requires text", { code: "INTERNAL" });
      }
      await act("type", { text, app_ref: binding.appRef });
    },

    async performSecondaryAction(elementIndex, action) {
      if (typeof action !== "string" || !action.trim()) {
        throw new ComputerUseError(
          "performSecondaryAction requires an action advertised by the element; do not guess one",
          { code: "ACTION_UNAVAILABLE" },
        );
      }
      await act("perform_action", {
        target: bindTarget(binding, elementIndex, "performSecondaryAction"),
        app_ref: binding.appRef,
        action,
      });
    },
  };
}

/**
 * Locate [start, length] by content.
 *
 * \`prefix\` / \`suffix\` disambiguate duplicate matches; \`selectionType\` collapses the selection to a caret position.
 * When the match is not unique it throws NOT_SELECTABLE and reports the number of candidates: silently taking the first would make the model edit at the wrong position.
 */
function resolveTextRange(binding, elementIndex, text, options) {
  if (text && typeof text === "object" && Number.isInteger(text.start)) {
    return [text.start, text.length ?? 0];
  }
  if (typeof text !== "string" || text.length === 0) {
    throw new ComputerUseError("selectText requires the text to locate", { code: "INTERNAL" });
  }
  const element = binding.elements?.[elementIndex];
  const value = typeof element?.value === "string" ? element.value : undefined;
  if (value === undefined) {
    throw new ComputerUseError(
      `selectText cannot locate text in element ${elementIndex}: the latest accessibility state exposed no value for it. Observe again, or use a range { start, length }.`,
      { code: "NOT_SELECTABLE", details: { elementIndex } },
    );
  }
  const needle = `${options?.prefix ?? ""}${text}${options?.suffix ?? ""}`;
  const hits = [];
  for (let at = value.indexOf(needle); at !== -1; at = value.indexOf(needle, at + 1)) {
    hits.push(at);
  }
  if (hits.length === 0) {
    throw new ComputerUseError(
      `selectText found no occurrence of the requested text in element ${elementIndex}`,
      { code: "NOT_SELECTABLE", details: { elementIndex } },
    );
  }
  if (hits.length > 1) {
    throw new ComputerUseError(
      `selectText matched ${hits.length} occurrences in element ${elementIndex}; disambiguate with prefix/suffix`,
      { code: "NOT_SELECTABLE", details: { elementIndex, matches: hits.length } },
    );
  }
  const start = hits[0] + (options?.prefix?.length ?? 0);
  const selectionType = options?.selectionType ?? "text";
  if (selectionType === "cursor_before") return [start, 0];
  if (selectionType === "cursor_after") return [start + text.length, 0];
  return [start, text.length];
}

/**
 * Key alias normalization: accepts xdotool / X keysym spellings (the model's prior is mostly this spelling),
 * and outputs Spark's internal token set. Input-side compatibility only, and the cross-platform modifier key rules are not changed
 * （macOS cmd，Linux / Windows ctrl）。
 */
const KEY_ALIASES = Object.freeze({
  return: "return", enter: "return", kp_enter: "return",
  control_l: "ctrl", control_r: "ctrl", control: "ctrl", ctrl: "ctrl",
  alt_l: "alt", alt_r: "alt", meta_l: "alt", alt: "alt",
  shift_l: "shift", shift_r: "shift", shift: "shift",
  escape: "esc", esc: "esc",
  prior: "pageup", next: "pagedown",
  // There used to be greater: ">": outputting ">" never passed the tool layer's allowlist (both before and after S2), so it was an end-to-end
  // dead path, and it would force the combination contract test (sdk-key-chord-contract.node-test.mjs) to open
  // an exemption, so it was removed. When ">" needs to be output, the token should first be added to the tool layer's canonical set.
  period: ".", comma: ",", slash: "/", minus: "-", equal: "=",
});

function normalizeKeyChord(chord, platform) {
  return chord
    .split("+")
    .map((raw) => {
      const token = raw.trim();
      const lower = token.toLowerCase();
      if (lower === "super_l" || lower === "super_r" || lower === "super") {
        return platform === "darwin" ? "cmd" : platform === "win32" ? "win" : "super";
      }
      return KEY_ALIASES[lower] ?? token;
    })
    .filter(Boolean)
    .join("+");
}

// ─────────────────────────────────────────────────────────── assembly

export async function setupComputerUseRuntime({ globals }) {
  const bridge = globals[BRIDGE_SYMBOL];
  if (!bridge || typeof bridge !== "object" || typeof bridge.call !== "function") {
    throw new Error(
      "Computer Use runtime bridge is unavailable. Use Computer Use from a Forge desktop or shared-host session.",
    );
  }
  bridge.assertAvailable?.();

  const platform = globals.process?.platform ?? process.platform;

  const call = async (methodName, args, options) => {
    // not-ready is a normal step of the Helper's cold start and not a failure: the payload explicitly asks to "wait a moment and retry the same
    // call". Retry only when retryable is true: an action that was possibly_sent is never replayed (see the constant comment).
    for (let attempt = 0; ; attempt += 1) {
      bridge.assertAvailable?.();
      const result = await bridge.call(methodName, args ?? {});
      const notReady = notReadyEnvelopeOf(result);
      if (!notReady) {
        // Display is controlled by the SDK's emit, and must not be inferred from the producer's index-bookkeeping flag.
        projectToHost(globals, result, options);
        return result;
      }
      if (notReady.retryable !== true || attempt >= NOT_READY_MAX_ATTEMPTS - 1) {
        // Not retryable, or the limit has been reached: hand the producer's own words and the reasonCode to the model,
        // and do not replace them with a generic sentence (that is exactly where trouble kept recurring today).
        throw new ComputerUseError(
          `${methodName}: ${notReady.message ?? "Computer Use is not ready."}`,
          {
            code: notReady.retryable === true ? "TIMEOUT" : "CONTROLLER_BUSY",
            details: {
              method: methodName,
              reasonCode: notReady.reasonCode,
              retryable: notReady.retryable === true,
              attempts: attempt + 1,
            },
          },
        );
      }
      await sleep(NOT_READY_BACKOFF_MS[Math.min(attempt, NOT_READY_BACKOFF_MS.length - 1)]);
    }
  };

  const ctx = { call, globals, platform };

  /** The view of each bound target inside the Worker; the real thing across cells is held by the shared host's session.*/
  const createBinding = (label, appRef) => ({
    label,
    appRef,
    stateId: undefined,
    frameId: undefined,
    elements: undefined,
    // Whether the baseline of the delta is a tree the model has **seen**. See observe() in createTarget.
    treeSeen: false,
  });

  const bindApp = async (target, windowId) => {
    let objectRef;
    let label = typeof target === "string" ? target : "";
    // Also accepts an app_ref object of the tool-layer kind. The SKILL puts the binding surface and the escape hatch side by side, and after the model learns
    // \`{bundle_id: ...}\` it very naturally passes it to getApp (that is exactly what happened on the real device on 2026-09-11,
    // hitting "getApp requires an app display name or bundle id"). The object form has no ambiguity,
    // and passing it straight through saves a round trip compared with making it go back and rewrite.
    if (target && typeof target === "object" && !Array.isArray(target)) {
      const direct = windowId === undefined ? { ...target } : { ...target, window_id: windowId };
      if (
        typeof direct.name !== "string" &&
        typeof direct.bundle_id !== "string" &&
        typeof direct.pid !== "number"
      ) {
        throw new ComputerUseError(
          "getApp needs an app display name, a bundle id, or {name|bundle_id|pid}",
          { code: "INVALID_APP" },
        );
      }
      objectRef = direct;
      label = String(direct.name ?? direct.bundle_id ?? direct.pid);
    } else if (typeof target !== "string" || !target.trim()) {
      throw new ComputerUseError(
        "getApp needs an app display name, a bundle id, or {name|bundle_id|pid}",
        { code: "INVALID_APP" },
      );
    }
    let appRef = objectRef ?? appRefFor(target, windowId);
    const binding = createBinding(label, appRef);
    const app = createTarget(ctx, binding);
    // At binding time only the identity is resolved, and the observation result stays in the host channel.
    let result = await call("get_app_state", {
      app_ref: appRef,
      include_screenshot: false,
      disable_diffing: true,
      // This tree is not shown to the model (the comment at line 981 below explains why), so it **cannot** be counted as
      // "a tree the model has seen". The consequence of not marking it (measured by a probe on 2026-09-15): the index displacement check compares the current tree
      // against itself, which is bound to agree, and the protection against silently clicking the wrong element is completely disabled.
      tree_shown_to_model: false,
    }, { emit: false });
    if (isAppNotFound(result) && objectRef === undefined) {
      // Only strings need a field guess; the object form is explicit, and a wrong guess is the caller's fault and not ours.
      const alternate = alternateAppRef(target, windowId);
      if (alternate) {
        appRef = alternate;
        binding.appRef = alternate;
        result = await call("get_app_state", {
          app_ref: alternate,
          include_screenshot: false,
          disable_diffing: true,
          tree_shown_to_model: false,
        }, { emit: false });
      }
    }
    assertOk("get_app_state", result);
    const state = appStateOf("get_app_state", result);
    binding.stateId = state.state_id;
    binding.elements = state.elements;
    // After a successful binding, converge app_ref into the **resolved identity**, and stop using the raw string the model gave.
    //
    // Bug cause (2026-09-12, real device): the model wrote \`getApp("<the Chinese localized name of Maps>")\`. The observation succeeded:
    // when capture_app cannot find a running app by name it takes the transparent bring-up branch, where the LaunchServices lookup can resolve
    // that name to com.apple.Maps. But the pressKey right after it in the same cell failed:
    //   press_key_to_app: app_ref did not resolve to a unique live application
    // because the name field of Maps in the active app list is the English "Maps", \`{name: <Chinese name>}\` matched zero rows, and the keyboard path
    // matches strictly against active apps only. The observation path is lenient and the input path is strict, and the two diverged there.
    //
    // The observation result already carried the resolved identity (state.app.pid / bundle_id), and it just had not been used. After converging,
    // localized names, fuzzy names and case differences are all resolved once at the first hop, and every later path gets an unambiguous identity.
    // Both fields are given: pid is exact (a process does not change within one cell), and bundle_id lets the broker side cross-check the identity.
    // If window_id is already bound it must be kept: it decides the synthetic-focus session of the macOS background keyboard.
    const resolvedPid = typeof state.app?.pid === "number" ? state.app.pid : undefined;
    const resolvedBundleId =
      typeof state.app?.bundle_id === "string" && state.app.bundle_id.trim()
        ? state.app.bundle_id
        : undefined;
    if (resolvedPid !== undefined || resolvedBundleId !== undefined) {
      const boundWindowId =
        typeof appRef?.window_id === "number" ? { window_id: appRef.window_id } : {};
      appRef = {
        ...(resolvedPid !== undefined ? { pid: resolvedPid } : {}),
        ...(resolvedBundleId !== undefined ? { bundle_id: resolvedBundleId } : {}),
        ...boundWindowId,
      };
      binding.appRef = appRef;
    }
    // The criterion is taken from the **final appRef**, not the positional argument windowId.
    //
    // Root cause of the bug (2026-09-17 re-check): this used to be written as \`windowId !== undefined\`, recognizing only the positional form
    // getWindow(target, id). But \`getApp({pid, window_id})\` can also pin the window
    // (objectRef passes straight through, see direct above), and on that path windowId is always undefined,
    // so this fail-closed check was skipped entirely: the Helper silently degraded to the frontmost window and returned only a note,
    // and the model went on operating on the wrong window. Both ways of pinning must go through the same validation.
    const boundWindow = typeof appRef?.window_id === "number" ? appRef.window_id : windowId;
    if (boundWindow !== undefined && state.window?.window_id_fallback === true) {
      // As it stands it silently degrades to the frontmost window and returns only a note, which the model easily misses and then keeps operating on the wrong window.
      throw new ComputerUseError(
        `Window ${boundWindow} of ${label} could not be resolved; the Helper fell back to the frontmost window. Call agent.computerUse.computer.list_windows to pick a fresh window_id.`,
        { code: "STALE_STATE", details: { app: label, windowId: boundWindow } },
      );
    }
    // getApp does not display the state (2026-09-13). It still does one observation (identity resolution, window validation and the index-resolution
    // baseline all need it), but no longer writes that tree into the output.
    //
    // Root cause: "getApp outputs the result automatically" pays off only when the kernel is **persistent**: \`const app = await
    // cua.getApp(...)\` survives across cells, a session calls getApp only once, and that display really does save one separate observation.
    // Spark's node_repl makes every cell a brand-new Worker and the binding does not cross cells, so **every cell has to
    // getApp again**, and that "display while at it" turned from "saving one round trip once" into "every cell gets one extra tree that is doomed to be voided".
    //
    // The cost is not only tokens. Measured on the real device (session sess_f14c07fd): of 8 cells, 5 spat out two trees,
    // and 36% of the tool output (43902/120854 characters) was earlier trees directly overwritten by later observations in the same cell; worse,
    // the same \`[35]\` pointed to two different elements within one cell's output (in the earlier 79-element tree it was
    // \`genericelement Yanbao Maquanying Homeland\`, and only in the later 105-element tree was it
    // \`button Tsinghua University\`), and **only the last tree** is what index resolution really uses, yet the output had
    // no marker saying so. Misreading it clicks an unrelated element without any error: that index is valid in the old tree.
    //
    // To see the state, explicitly call getAXState(), consistent with the other observation methods.
    //
    // A structured element view. The public observation methods of Target give only strings, but the model writes code, and within a single cell
    // "observe → find element → act" saves a round trip; when the tree is trimmed by priority (the \`indices are sparse\` note in targeting/format.ts),
    // it is also the model's only way to get the indexes of hidden elements. So it has been
    // promoted to a **documented member** (the Keyboard section of the SKILL + the API section of docs/computer-use.md),
    // and keeping enumerable:false is only so that it stays out of Object.keys: R2's "Target has 0 additional members"
    // refers to the frozen **enumerable** public surface, and is not a ban on named escape hatches.
    Object.defineProperty(app, "elements", {
      enumerable: false,
      value: async () => {
        // A different tier from getScreenshot (corrected 2026-10-25): the return value (the element table with index)
        // goes back to the JS the model wrote: els[3].index goes straight into click arguments, and this table is the model's source of information
        // for choosing a target, which makes it "model-visible". The 2026-09-16 review took "do not emit" and marked it
        // false across the board together with bindApp/getScreenshot, hiding the essential difference (the return values of those two
        // contain no tree); the real consequence of false is that the displacement ledger keeps only an older tree, and when the model clicks with the fresh indexes from
        // elements(), the old tree is compared against the new tree, giving element_index_shifted
        // false positives (and real shifts cannot be stopped at the same time). After booking it, the producer ledger agrees with what the model actually saw.
        //
        // The diff baseline problem is unaffected: binding.treeSeen is still cleared (treeSeen governs the emit
        // display surface's whole-tree commitment, orthogonal to bookkeeping), and the next getAXState still forces the whole tree as before.
        const fresh = appStateOf(
          "get_app_state",
          await call("get_app_state", { app_ref: appRef, tree_shown_to_model: true }, { emit: false }),
        );
        binding.stateId = fresh.state_id;
        binding.elements = fresh.elements;
        binding.treeSeen = false;
        return fresh.elements;
      },
    });
    return app;
  };

  const inventory = async (options) => {
    const result = await call("list_apps", {}, options);
    assertOk("list_apps", result);
    const apps = [];
    for (const text of textBlocks(result)) {
      const parsed = parseJsonValue(text);
      if (Array.isArray(parsed?.apps)) apps.push(...parsed.apps);
      else if (Array.isArray(parsed)) apps.push(...parsed);
    }
    const state = { apps };
    emitText(globals, JSON.stringify(state, null, 2), options);
    return state;
  };

  // \`cua.computer\`: the platform-specific escape hatch, exposing additional platform-related computer APIs.
  // Its content is the 14 live tools, with input schemas kept verbatim.
  //
  // The return value is **unwrapped** (2026-09-16): before this it returned the MCP envelope as is, so the model got
  // \`{content:[{type:"text",text:"[...]"}],_meta:{...}}\` and had to \`JSON.parse(r.content[0].text)\` itself.
  // Real device cost (list_windows): of 4964 characters the useful payload was only 1723 (35%), and the other 65% was the envelope and
  // the app icon base64 in \`_meta\` (cap 24KiB ⇒ worst-case base64 ~32KiB). And \`_meta\` is by design
  // **host-only** (the target-app-display design doc: host-only, "stripped before handlers
  // observe responses"), and projectToHost already sends it separately to the host for display, so leaking it to the model is
  // a contract violation and not a contract choice. Even the design doc's own example is written as \`wins[1].window_id\` (treating it as a bare array),
  // which shows "keep the envelope" was never behavior anyone relied on; a grep over the whole repo also confirms zero consumers.
  const unwrapEnvelope = (result) => {
    if (result === null || typeof result !== "object") return result;
    if (!Array.isArray(result.content)) return result;
    // The newly added compact metadata copy is already shown by the host, and is excluded when unwrapping to keep the return type of single-payload calls.
    const metadataText =
      result.structuredContent && JSON.stringify(forDisplay(result.structuredContent));
    const content =
      result.content.length > 1 && typeof metadataText === "string"
        ? result.content.filter((block) => block?.type !== "text" || block.text !== metadataText)
        : result.content;
    const textBlocks = content.filter(
      (block) => block && block.type === "text" && typeof block.text === "string",
    );
    // Unwrap only for the clear shape of "a single text block"; multiple blocks / images and the like are returned as is,
    // to avoid guessing a shape we do not recognize into a bare value.
    if (textBlocks.length !== 1 || content.length !== 1) return result;
    const text = textBlocks[0].text;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  };
  const computer = Object.create(null);
  Object.defineProperty(computer, "target", {
    enumerable: true,
    value: platform === "darwin" ? "mac" : platform === "win32" ? "windows" : "linux",
  });
  const excluded = new Set(PLATFORM_EXCLUDED_METHODS[platform] ?? []);
  for (const methodName of COMPUTER_METHOD_NAMES) {
    if (excluded.has(methodName)) continue;
    Object.defineProperty(computer, methodName, {
      enumerable: true,
      value: async (args = {}) => unwrapEnvelope(await call(methodName, args)),
    });
  }

  const cua = {
    async getState(options) {
      return await inventory(options);
    },
    async getApp(target) {
      return await bindApp(target);
    },
    async listApps(options) {
      return (await inventory(options)).apps;
    },
    computer: Object.freeze(computer),
    async requestAccess(capabilities) {
      const result = await call("request_access", capabilities ? { capabilities } : {});
      assertOk("request_access", result);
      const texts = textBlocks(result);
      return parseJsonRecord(texts[0]) ?? { ready: true };
    },
    async stop(reason) {
      const result = await call("stop_computer_control", reason ? { reason } : {});
      assertOk("stop_computer_control", result);
    },
  };
  // Undocumented member: window binding. Window addressing differs greatly across platforms (some platforms have no window addressing, some address everything
  // by Window objects), and Spark names it uniformly on all three platforms and does not split the public surface by platform,
  // so window addressing stays in the escape hatch + this undocumented entry point.
  Object.defineProperty(cua, "getWindow", {
    enumerable: false,
    value: async (target, windowId) => await bindApp(target, windowId),
  });

  // The entry point is \`agent.computerUse\` (Spark's own namespace convention, alongside agent.documentation /
  // (alongside agent.browsers), and no bare \`cua\` global is injected.
  // The flat 14 tools are under \`agent.computerUse.computer.*\` (COMPUTER_METHOD_NAMES).
  const agent = (globals.agent ??= {});
  agent.computerUse = cua;

  const previousDocumentation = agent.documentation;
  const previousGet =
    previousDocumentation && typeof previousDocumentation.get === "function"
      ? previousDocumentation.get.bind(previousDocumentation)
      : undefined;
  agent.documentation = Object.freeze({
    get: async (name) => {
      // Browser Use's documentation loader must be forwarded as is: CUA recognizes only its own one name.
      if (name !== "computer-use") {
        if (previousGet) return await previousGet(name);
        throw new Error(`Unknown documentation entry: ${name}`);
      }
      if (typeof bridge.documentationRoot !== "string") {
        throw new Error("Computer Use documentation is unavailable");
      }
      return await readFile(join(bridge.documentationRoot, "computer-use.md"), "utf8");
    },
  });

  return cua;
}

export { COMPUTER_METHOD_NAMES, PLATFORM_EXCLUDED_METHODS, ComputerUseError, normalizeKeyChord, KEY_ALIASES };
