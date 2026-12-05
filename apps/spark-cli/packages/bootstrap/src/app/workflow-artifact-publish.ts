// ============================================================
// The execution side of artifact publishing (Boundary B executeArtifactPublish)
// ============================================================
// Note on terminology: artifact in this file always means the **user-facing
// artifact** - the bytes a script delivers via `artifact.file` / `artifact.markdown` for the **user** to see; not the engine-internal
// artifact (`RunSettlement.artifact`, the top-level return value of `serializeWorkflowArtifact`, which is for
// the **model** to see). This file does not touch the latter.
//
// The same division line as workflow-world-read.ts: the driver body (workflow-driver.ts) orchestrates actor sessions and
// turns, and this half turns one `(op, id, path | content, opts)` into a real **byte copy**,
// touching neither sessions, nor the model, nor the journal. Four things live here, and only here:
//   1. **Shape validation of args and opts**. The engine only guarantees `id` and payload are non-empty strings (runtime guardrails);
//      `opts` is the script third arg passed verbatim - "what a title looks like" belongs to this side, with the same discipline as
//      `worldReadStringArgs`: fail loudly, never `String(...)`-coerce.
//   2. **Path resolution and out-of-bounds judgment**. The resolver reuses the world-read one (`resolveWithinWorkspace`),
//      plus one realpath re-check - see {@link resolveWorkspaceFile}.
//   3. **Enforcement of the caps**. The constants live in the pure package (`ARTIFACT_CAPS`); enforcement lives here, because only this side can read the
//      bytes; over the cap, always **refuse, never truncate** (same house policy as world-read - a silently truncated PDF
//      is a bad deliverable, while a refusal naming the cap is a contract the script can rewrite itself against).
//   4. **Write the tool-artifact store**, normalizing the store receipt into an `ArtifactVersionRecord`.
//
// Refusals are always structured `WorkflowError`s (codes: ArtifactSourceMissing /
// ArtifactPathOutsideWorkspace / ArtifactTooLarge / ArtifactStoreUnavailable), because a content member
// is a `catch`-able promise inside the script - the gating idiom `try { await artifact.file(…) } catch { … }`
// presupposes exactly that these refusals can reach the script.

import { realpath } from "node:fs/promises";
import { basename } from "node:path";
import {
  isFileSystemPortError,
  type FileSystemPort,
  type FileSystemReadBytesResult,
  type SessionId,
  type ToolArtifactStorePort,
  type ToolArtifactWriteResult,
} from "@spark/contracts";
import {
  ARTIFACT_CAPS,
  ARTIFACT_ID_PATTERN,
  WorkflowError,
  type ArtifactPublishRequest,
  type ArtifactVersionRecord,
} from "@spark/dynamic-workflow";
import { resolveWithinWorkspace, toWorkspaceRelative } from "./workflow-world-read.js";

/** The ports and base directory artifact publishing needs (a subset of driver deps, same as {@link WorldReadDeps}). */
interface ArtifactPublishDeps {
  /** The filesystem port used to read the bytes of the file being published. */
  readonly fileSystemPort: FileSystemPort;
  /** The base directory of path resolution and relativization (the workspace root). */
  readonly cwd: string;
  /**
   * Where the bytes land. **Optional**: pure replay / fake assemblies have no store.
   * Absent, the content members refuse loudly with `ArtifactStoreUnavailable` - not a silent degradation into
   * "published an empty artifact", and not a fallback to writing the workspace.
   */
  readonly artifactStore?: ToolArtifactStorePort;
  /**
   * The session scope of store writes = this-run **parent session**. Paired with `artifactStore`:
   * every store write is accounted per session (`zcode-artifact://<session>/<id>`), and without a session id
   * no record readable back later can be written. Both present means the publish capability is assembled; either missing means
   * `ArtifactStoreUnavailable` (a missing store is "this assembly has no storage", a missing id is a wiring error - to the
   * script both are the same thing: this publish cannot be done, and it must be loud).
   */
  readonly parentSessionId?: SessionId;
}

/**
 * Execute one content-artifact publish: validate the shape -> confirm the store is present -> take the bytes (file read / markdown body) ->
 * write the store -> normalize into the persisted record.
 *
 * The order is not arbitrary: **shape first, store next, IO last**. Shape validation is the cheapest and assembly-independent; with the store absent,
 * a disk read is wasted work, and worse, it would mask the real cause ("this assembly has no storage at all")
 * with an `ArtifactSourceMissing`.
 */
export async function executeArtifactPublish(
  deps: ArtifactPublishDeps,
  request: ArtifactPublishRequest,
): Promise<ArtifactVersionRecord> {
  assertArtifactId(request);
  const opts = artifactPublishOptions(request);
  const store = requireArtifactStore(deps, request);
  const payload =
    request.op === "file"
      ? await readFilePayload(deps, request, opts)
      : markdownPayload(request);
  const written = await writePayload(store, request, payload);
  return {
    id: request.id,
    kind: request.op,
    version: request.version,
    ...(opts.title === undefined ? {} : { title: opts.title }),
    ...(opts.description === undefined ? {} : { description: opts.description }),
    // contentType takes the **locally computed** one, not the store receipt: the extension table plus the `opts.contentType`
    // override jointly decide the content type, and the UI switches on this string; letting the store normalization (it back-derives the type from
    // the on-disk file name) become the authority would make one dispatch result depend on the store implementation.
    contentType: payload.contentType,
    // bytes / uri take the store receipt: that is **the copy that truly landed in the store**, and the one read back later.
    bytes: written.bytes,
    uri: written.uri,
    ...(payload.kind === "binary" ? { sourcePath: payload.sourcePath } : {}),
    // The engine has no clock (pure core, replayable), so the publish moment is filled by this side. The publish moment is a required field.
    publishedAt: Date.now(),
  };
}

// ---- internal: shape validation ----

/** The validated `opts` (the facade `ArtifactOptions` / `ArtifactFileOptions`). */
interface ArtifactPublishOptions {
  title?: string;
  description?: string;
  /** Only `file` reads it: markdown is always `text/markdown`. */
  contentType?: string;
}

/**
 * The runtime guardrail of an artifact id. The compile-time literal diagnostic (the analyzer) is the front gate, and the engine blocked once more with "must be a non-empty
 * string" - the charset and length are validated once more here because **only this side uses the id as a key**: it goes into the store
 * `toolCallId` and ends up as a segment of the on-disk file name. An illegal id reaching here can only mean something bypassed compilation,
 * and it gets `DriverError` rather than some `Artifact*` code, so those codes keep meaning their own one thing each.
 */
function assertArtifactId(request: ArtifactPublishRequest): void {
  const { id } = request;
  if (id.length > ARTIFACT_CAPS.maxIdLength || !ARTIFACT_ID_PATTERN.test(id)) {
    throw new WorkflowError(
      "DriverError",
      `artifact.${request.op}: id '${id}' is not a valid artifact id. Use at most ` +
        `${ARTIFACT_CAPS.maxIdLength} characters from [A-Za-z0-9_.-].`,
    );
  }
}

/**
 * Take out and validate the script-given `opts`. The three rules share a source with {@link worldRunArgs}:
 *   1. Absent is legal (`opts?`); present must be an options object (not an array, not null).
 *   2. Known keys are validated one by one for type and cap, **never coerced** - a title `String(undefined)` turned into
 *      `"undefined"` would show on the card as an inexplicable string instead of a fixable error.
 *   3. Unknown keys are silently ignored (the facade type signature already blocks them at compile time; erroring for them at runtime would only
 *      move a compile-time problem to runtime). The `markdown` family therefore never reads `contentType` at all.
 */
function artifactPublishOptions(request: ArtifactPublishRequest): ArtifactPublishOptions {
  const raw = request.opts;
  if (raw === undefined) return {};
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new WorkflowError(
      "DriverError",
      `artifact.${request.op}: opts must be an options object, got ${describeArg(raw)}. ` +
        `Pass an object or omit the argument.`,
    );
  }
  const bag = raw as { title?: unknown; description?: unknown; contentType?: unknown };
  const title = optionalText(request, "title", bag.title, ARTIFACT_CAPS.maxTitleLength);
  const description = optionalText(
    request,
    "description",
    bag.description,
    ARTIFACT_CAPS.maxDescriptionLength,
  );
  const contentType = request.op === "file" ? optionalContentType(request, bag.contentType) : undefined;
  return {
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
    ...(contentType === undefined ? {} : { contentType }),
  };
}

/** An optional bounded text option (title / description). Length counts characters (UTF-16 code units). */
function optionalText(
  request: ArtifactPublishRequest,
  name: string,
  value: unknown,
  max: number,
): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new WorkflowError(
      "DriverError",
      `artifact.${request.op}: opts.${name} must be a string, got ${describeArg(value)}.`,
    );
  }
  if (value.length > max) {
    // Refuse rather than truncate: a title with its second half cut off is a **normal-looking** bad deliverable, and nowhere on the card
    // could say "this was cut".
    throw new WorkflowError(
      "ArtifactTooLarge",
      `artifact.${request.op}: opts.${name} is ${value.length} characters, over the cap of ` +
        `${max}. Shorten it.`,
    );
  }
  return value;
}

/**
 * The override value of `opts.contentType`. It must be a bare MIME **without parameters** (`type/subtype`): this string
 * consumers are exact UI dispatches (`text/markdown` goes to the markdown card, `application/pdf` to the pdf card),
 * and a `text/markdown; charset=utf-8` would miss that branch wholesale, showing as "type clearly written yet landed in the download card".
 */
function optionalContentType(request: ArtifactPublishRequest, value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new WorkflowError(
      "DriverError",
      `artifact.file: opts.contentType must be a string, got ${describeArg(value)}.`,
    );
  }
  if (!CONTENT_TYPE_PATTERN.test(value)) {
    throw new WorkflowError(
      "DriverError",
      `artifact.file: opts.contentType '${value}' is not a bare MIME type such as ` +
        `'application/pdf'. Drop any parameters ('; charset=...'); the viewer dispatches on ` +
        `the exact string.`,
    );
  }
  return value;
}

// ---- internal: take the bytes ----

/** One content to write into the store. `file` goes through the binary write, `markdown` through the text write. */
type ArtifactPayload =
  | {
      readonly kind: "binary";
      readonly bytes: Uint8Array;
      readonly contentType: string;
      /** The extension of the on-disk file name (the store back-derives the type from the file name on read-back, so it must be faithful). */
      readonly extension?: string;
      /** The workspace-relative original path (provenance + "show in workspace"). */
      readonly sourcePath: string;
    }
  | { readonly kind: "text"; readonly text: string; readonly contentType: "text/markdown" };

/**
 * `artifact.file(id, path, opts)`: resolve the path -> read the bytes (cap+1 probe) -> decide contentType.
 */
async function readFilePayload(
  deps: ArtifactPublishDeps,
  request: ArtifactPublishRequest,
  opts: ArtifactPublishOptions,
): Promise<ArtifactPayload> {
  const given = request.path;
  if (typeof given !== "string" || given === "") {
    // The engine already validated the payload is a string; an empty string can only come from a wiring error.
    throw new WorkflowError(
      "DriverError",
      `artifact.file: path must be a non-empty string, got ${describeArg(given)}. Pass the ` +
        `workspace-relative path the subagent wrote.`,
    );
  }
  const { real, relative } = await resolveWorkspaceFile(deps, given);
  const bytes = await readCappedBytes(deps, given, real);
  const extension = fileExtension(real);
  return {
    kind: "binary",
    bytes,
    contentType:
      opts.contentType ??
      (extension === undefined ? undefined : EXTENSION_CONTENT_TYPES[extension]) ??
      // Not in the extension table = no guessing (no magic-bytes sniffing). The UI accordingly gives a "download / show in
      // workspace" card instead of rendering something it cannot read.
      "application/octet-stream",
    ...(extension === undefined ? {} : { extension }),
    sourcePath: relative,
  };
}

/**
 * Resolve the script-given **workspace-relative** path into a readable real path, judging out-of-bounds twice.
 *
 * The first is lexical ({@link resolveWithinWorkspace}, the same criterion as `files.read`); the second is after
 * realpath - **a symlink is judged out-of-bounds by its resolved real path**. The world-read
 * side deliberately does only the lexical check (the bytes read out are the value the script itself sees; out-of-bounds or not is the script own responsibility),
 * and this side cannot copy that: publishing **copies bytes into a durable store and puts them in front of the user** - one symlink could turn
 * `~/.ssh/id_rsa` into a card. This re-check is where that invariant lands on the write side.
 *
 * `cwd` itself is realpath-ed too: on macOS `/tmp` is a symlink to `/private/tmp`, and without normalizing, every
 * file inside the workspace would be judged out-of-bounds.
 */
async function resolveWorkspaceFile(
  deps: ArtifactPublishDeps,
  given: string,
): Promise<{ real: string; relative: string }> {
  const resolved = resolveWithinWorkspace(deps.cwd, given);
  if (resolved === undefined) throw outsideWorkspace(given);
  // The provenance uses **the path the script gave** (normalized), not the realpath: the card "show in workspace" must
  // point back at the location the user recognizes, not at the symlink landing spot.
  const relative = toWorkspaceRelative(deps.cwd, resolved);

  let realCwd: string;
  let real: string;
  try {
    realCwd = await realpath(deps.cwd);
  } catch (cause) {
    throw new WorkflowError(
      "DriverError",
      `artifact.file: cannot resolve the workspace root '${deps.cwd}': ${errorText(cause)}`,
      { cause },
    );
  }
  try {
    real = await realpath(resolved);
  } catch (cause) {
    // ENOENT (including a missing intermediate segment) walks here: a nonexistent path and "pointing at a nonexistent symlink target" are the same thing.
    throw sourceMissing(given, cause);
  }
  if (resolveWithinWorkspace(realCwd, real) === undefined) throw outsideWorkspace(given);
  return { real, relative };
}

/**
 * Read the bytes with the **cap+1 probe**: the port `maxBytes` means "over it is `too_large`, never truncated", so reading cap+1
 * distinguishes "exactly cap bytes" (let through) from "over cap" (refused), reading at most one extra byte.
 * The same idiom as `files.grep` / `git.diff`.
 */
async function readCappedBytes(
  deps: ArtifactPublishDeps,
  given: string,
  path: string,
): Promise<Uint8Array> {
  const cap = ARTIFACT_CAPS.maxFileBytes;
  let result: FileSystemReadBytesResult;
  try {
    result = await deps.fileSystemPort.readBinaryFile({ path, maxBytes: cap + 1 });
  } catch (cause) {
    if (isFileSystemPortError(cause)) {
      if (cause.code === "too_large") throw tooLarge(given, cap);
      // not_found / is_directory / not_file all mean "there is no publishable ordinary file here".
      if (cause.code === "not_found" || cause.code === "is_directory" || cause.code === "not_file") {
        throw sourceMissing(given, cause);
      }
    }
    throw new WorkflowError(
      "DriverError",
      `artifact.file: failed to read '${given}': ${errorText(cause)}`,
      { cause },
    );
  }
  if (result.content.byteLength > cap) throw tooLarge(given, cap);
  return result.content;
}

/** `artifact.markdown(id, content, opts)`: the body counts bytes as UTF-8, refused over the cap. */
function markdownPayload(request: ArtifactPublishRequest): ArtifactPayload {
  const content = request.content;
  if (typeof content !== "string") {
    throw new WorkflowError(
      "DriverError",
      `artifact.markdown: content must be a string, got ${describeArg(content)}.`,
    );
  }
  const bytes = Buffer.byteLength(content, "utf8");
  const cap = ARTIFACT_CAPS.maxMarkdownBytes;
  if (bytes > cap) {
    throw new WorkflowError(
      "ArtifactTooLarge",
      `artifact.markdown: content is ${bytes} bytes, over the cap of ${cap} bytes. Shorten ` +
        `it, or write the long content to a workspace file and publish it with artifact.file.`,
    );
  }
  return { kind: "text", text: content, contentType: "text/markdown" };
}

// ---- internal: write the store ----

/** The confirmed-usable publish landing spot: the store itself + the session scope (see {@link ArtifactPublishDeps}). */
interface ArtifactStoreTarget {
  readonly store: ToolArtifactStorePort;
  readonly sessionId: SessionId;
}

/**
 * Confirm this publish has a landing spot, else `ArtifactStoreUnavailable`. **Probed per op**: a file needs the binary write
 * (`writeToolResultBinaryArtifact` is an optional method on the port), markdown needs only the text write. A text-write-only
 * store can therefore publish markdown but not files - and "cannot publish" is a named refusal, not shoving a PDF
 * into the text channel as UTF-8 (which would silently destroy the bytes).
 */
function requireArtifactStore(
  deps: ArtifactPublishDeps,
  request: ArtifactPublishRequest,
): ArtifactStoreTarget {
  const store = deps.artifactStore;
  if (store === undefined) {
    throw new WorkflowError(
      "ArtifactStoreUnavailable",
      `artifact.${request.op}: cannot publish "${request.id}" because this assembly has no ` +
        `artifact store.`,
    );
  }
  if (request.op === "file" && store.writeToolResultBinaryArtifact === undefined) {
    throw new WorkflowError(
      "ArtifactStoreUnavailable",
      `artifact.file: cannot publish "${request.id}" because this assembly's artifact store ` +
        `does not support binary writes.`,
    );
  }
  const sessionId = deps.parentSessionId;
  if (sessionId === undefined || sessionId === "") {
    // A store present with the session id absent can only be a wiring error (the two come and go together in the production assembly). Still the same
    // code is reported: to the script it is the same thing - this publish has no landing spot.
    throw new WorkflowError(
      "ArtifactStoreUnavailable",
      `artifact.${request.op}: cannot publish "${request.id}" because the artifact store has ` +
        `no session scope (parent session id not wired).`,
    );
  }
  return { store, sessionId };
}

/**
 * Write the store. The four-argument constraints:
 *   - `retention: "project"` - artifacts must outlive the session (the hub reads artifacts of run history across sessions).
 *   - `toolName: "CreateWorkflow"` - the owning tool of a publish is the one that started this run.
 *   - `toolCallId: `${runId}:${siteId}@${ordinal}`` - one copy of bytes per version, and (run, site, ordinal)
 *     uniquely identifies one publish (the version number is computed by the engine before dispatch; rerunning the same version = the same ordinal).
 *   - `sessionId` = the parent session.
 */
async function writePayload(
  target: ArtifactStoreTarget,
  request: ArtifactPublishRequest,
  payload: ArtifactPayload,
): Promise<ToolArtifactWriteResult> {
  const common = {
    sessionId: target.sessionId,
    toolCallId: `${request.runId}:${request.siteId}@${request.ordinal}`,
    toolName: ARTIFACT_TOOL_NAME,
    retention: "project" as const,
  };
  try {
    if (payload.kind === "text") {
      return await target.store.writeToolResultArtifact({
        ...common,
        content: payload.text,
        contentType: payload.contentType,
      });
    }
    // The binary-write existence was already probed in requireArtifactStore (the op === "file" branch).
    const writeBinary = target.store.writeToolResultBinaryArtifact;
    if (writeBinary === undefined) {
      throw new WorkflowError(
        "ArtifactStoreUnavailable",
        `artifact.file: cannot publish "${request.id}" because this assembly's artifact store ` +
          `does not support binary writes.`,
      );
    }
    return await writeBinary.call(target.store, {
      ...common,
      content: payload.bytes,
      contentType: payload.contentType,
      // The extension goes to the store along with the bytes: on read-back it back-derives the type from the on-disk file name, and losing the extension would read an
      // .xlsx as application/octet-stream.
      ...(payload.extension === undefined ? {} : { extension: payload.extension }),
    });
  } catch (cause) {
    if (cause instanceof WorkflowError) throw cause;
    // A write failure (disk full, permissions, the store own error) is a **concrete** failure, not the same thing as "no store",
    // so ArtifactStoreUnavailable is not reused: carry the cause text, so the journal
    // failure_json can say why.
    throw new WorkflowError(
      "DriverError",
      `artifact.${request.op}: writing "${request.id}" v${request.version} to the artifact ` +
        `store failed: ${errorText(cause)}`,
      { cause },
    );
  }
}

// ---- pure helpers ----

/** The owning tool name of an artifact in the store: a publish is the product of this `CreateWorkflow` call. */
const ARTIFACT_TOOL_NAME = "CreateWorkflow";

/**
 * Extension -> MIME. Anything outside the table is `application/octet-stream`:
 * **no content sniffing** (magic bytes would introduce a second criterion, and two criteria sooner or later give two answers).
 *
 * Why not reuse core `inferAttachmentMimeFromPath`: that table serves **model-input attachments**,
 * whose fallback is `text/plain` (feeding everything text-like to the model is the wanted behavior there). The consumer here is the UI
 * dispatch, whose fallback must be "I do not know it, give the download card" - the same fallback has exactly opposite correct values in the two places.
 */
const EXTENSION_CONTENT_TYPES: Readonly<Record<string, string>> = {
  csv: "text/csv",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  gif: "image/gif",
  htm: "text/html",
  html: "text/html",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  json: "application/json",
  markdown: "text/markdown",
  md: "text/markdown",
  pdf: "application/pdf",
  png: "image/png",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  svg: "image/svg+xml",
  txt: "text/plain",
  webp: "image/webp",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

/** A bare MIME (`type/subtype`, no parameters). See {@link optionalContentType} for the reason. */
const CONTENT_TYPE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*$/;

/**
 * The file-name extension (lowercase, no dot). Only `[a-z0-9]+` is recognized: `archive.tar.gz` takes `gz`,
 * and `Makefile`, `.gitignore` (dot-leading, no suffix) and `report.v2 final` all count as extensionless.
 */
function fileExtension(path: string): string | undefined {
  const name = basename(path);
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return undefined;
  const ext = name.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]+$/.test(ext) ? ext : undefined;
}

function outsideWorkspace(given: string): WorkflowError {
  return new WorkflowError(
    "ArtifactPathOutsideWorkspace",
    `artifact.file: path '${given}' resolves outside the workspace (symlinks are judged by ` +
      `their real path). Only files inside the workspace can be published.`,
  );
}

function sourceMissing(given: string, cause: unknown): WorkflowError {
  return new WorkflowError(
    "ArtifactSourceMissing",
    `artifact.file: '${given}' does not exist or is not a regular file. Confirm the subagent ` +
      `actually wrote it before publishing.`,
    { cause },
  );
}

function tooLarge(given: string, cap: number): WorkflowError {
  return new WorkflowError(
    "ArtifactTooLarge",
    `artifact.file: '${given}' is over the cap of ${cap} bytes. Publish a smaller artifact ` +
      `(a summary, a slice, or a compressed version).`,
  );
}

/** A short description of the argument shape (error messages only; the full content is never echoed). */
function describeArg(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  return Array.isArray(value) ? "array" : typeof value;
}

/** A one-line text of any thrown thing (for error messages). */
function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
