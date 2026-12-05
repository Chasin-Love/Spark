import { createContext, runInContext, type Context } from "node:vm";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { IifeContextExecutor, type ReplExecutor } from "./executors.js";
import {
  PROCESS_MODULE_IDS,
  createReplRequire,
  createProtocolSafeProcessFacade,
  normalizeReplError,
  stringifyReplResult,
} from "./node-repl-runtime-helpers.js";

/** An image collected by the REPL (nodeRepl.emitImage).*/
export interface NodeReplImage {
  base64: string;
  mimeType: string;
}

/** An SDK/bridge result block; keeps MCP's structured fields without making core depend on MCP SDK types.*/
export interface NodeReplStructuredResult {
  content: Array<{ type: string; [key: string]: unknown }>;
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

/**
 * The target app identity of this cell operation (Computer Use).
 *
 * Recorded only by the host's CUA bridge when a broker response arrives - it is not on the REPL globals a cell can write, so the model cannot change it.
 * `nodeRepl.setResponseMeta` / `nodeRepl.emitStructuredResult` are both model-writable channels, so producer app metadata
 * arriving through them is untrusted and must be dropped in toMcpRunResult.
 */
export interface NodeReplCuaAppIdentity {
  appKey: string;
  displayName?: string;
}

/** The output sink: nodeRepl.write / console inside the REPL converge here; emitImage collects images.*/
export interface NodeReplWriteSink {
  write(text: string): void;
  images: NodeReplImage[];
  browserScreenshots: NodeReplImage[];
  structuredResults: NodeReplStructuredResult[];
  responseMeta: Record<string, unknown>;
  cuaApps: NodeReplCuaAppIdentity[];
}

export interface NodeReplRunResult {
  /** Stringification of the last/return value (may be undefined).*/
  result?: string;
  /** The output collected from nodeRepl.write + console during this run.*/
  logs: string;
  /** The structured error on a throw (does not crash the process).*/
  error?: { name: string; message: string; stack?: string };
  /** The images nodeRepl.emitImage collected during this run (e.g. screenshots).*/
  images?: NodeReplImage[];
  /** The indices in images confirmed to come from this run's explicit tab.screenshot().*/
  browserScreenshotImageIndices?: number[];
  /** The structured result the SDK wrote through its dedicated channel; outranks console/REPL echo.*/
  structuredResults?: NodeReplStructuredResult[];
  /** The metadata nodeRepl.setResponseMeta set during this run.*/
  responseMeta?: Record<string, unknown>;
  /** The app operated by this cell's last identity-establishing CUA call; recorded by the host bridge, not writable by the model.*/
  cuaApp?: NodeReplCuaAppIdentity;
}

export type NodeReplRequestMeta = Record<string, unknown>;

export interface NodeReplSessionOptions {
  /** Extra globals injected into the REPL globals (e.g. the browser execute bridge, the agent object).*/
  injectedGlobals?: Record<PropertyKey, unknown> | (() => Record<PropertyKey, unknown>);
  /** The MCP stdio runtime uses a protocol-guard process facade, preventing a cell from killing the process or corrupting protocol stdout; it does not limit cell capability.*/
  protectProtocolStdio?: boolean;
}

function browserScreenshotIndexResult(
  images: readonly NodeReplImage[],
  browserScreenshots: readonly NodeReplImage[],
): Pick<NodeReplRunResult, "browserScreenshotImageIndices"> {
  const browserScreenshotImageIndices = matchBrowserScreenshotImageIndices(images, browserScreenshots);
  return browserScreenshotImageIndices.length > 0 ? { browserScreenshotImageIndices } : {};
}

/**
 * Which indices in images are real browser screenshots: matched one by one by mimeType + bytes, each screenshot claimable only once.
 * The node-repl-host main thread uses it to map the screenshots recorded in the ledger onto the cell's output images
 * (apps/spark-cli/docs/design/v2/tool/20-node-repl-call-ledger.md 'result assembly').
 */
export function matchBrowserScreenshotImageIndices(
  images: readonly NodeReplImage[],
  browserScreenshots: readonly NodeReplImage[],
): number[] {
  if (images.length === 0 || browserScreenshots.length === 0) return [];

  const remainingByPayload = new Map<string, number>();
  for (const screenshot of browserScreenshots) {
    const key = `${screenshot.mimeType}\u0000${screenshot.base64}`;
    remainingByPayload.set(key, (remainingByPayload.get(key) ?? 0) + 1);
  }

  const browserScreenshotImageIndices: number[] = [];
  images.forEach((image, index) => {
    const key = `${image.mimeType}\u0000${image.base64}`;
    const remaining = remainingByPayload.get(key) ?? 0;
    if (remaining <= 0) return;
    browserScreenshotImageIndices.push(index);
    remainingByPayload.set(key, remaining - 1);
  });
  return browserScreenshotImageIndices;
}

/**
 * With several CUA calls in one cell, the last identity-establishing one wins, consistent with `_meta`'s existing last-write-wins.
 * Calls producing no primary (list_apps items mode, request_access / stop's none) never
 * enter this array, so they cannot overwrite an earlier action's identity.
 */
function latestCuaAppResult(
  cuaApps: readonly NodeReplCuaAppIdentity[],
): Pick<NodeReplRunResult, "cuaApp"> {
  const cuaApp = cuaApps.at(-1);
  return cuaApp ? { cuaApp } : {};
}

/**
 * NodeReplSession: a persistent in-process JavaScript execution engine for the calling process.
 *
 * One instance per session; the REPL globals are the globalThis the model sees, holding state across run() calls.
 * Top-level await runs via an async IIFE, dynamic loading goes through the injected importModule(), and results return uniformly structured.
 *
 * Capability note: a cell runs with the agent's privileges, no sandbox - it can load any module, read and write files, and spawn child processes.
 * The vm context only isolates each call's global state; the protocol-guard process facade only protects MCP stdio and the host process lifecycle.
 * The MCP entry's js is approved as high/system, never through Bash's guarded dangerous-command matching.
 */
export class NodeReplSession {
  private context: Context;
  private readonly createInjectedGlobals: () => Record<PropertyKey, unknown>;
  private readonly protocolSafeProcess: Readonly<Record<string, unknown>> | undefined;
  private currentSink: NodeReplWriteSink | null = null;
  private nodeReplApi: {
    requestMeta: NodeReplRequestMeta;
    emitStructuredResult: (result: unknown) => void;
  } | null = null;
  private disposed = false;
  private cleanupContextResources: () => void = () => undefined;
  /** The execution+persistence strategy (route B by default); swapping the executor swaps the route, the run body unchanged.*/
  private readonly executor: ReplExecutor;

  constructor(options: NodeReplSessionOptions = {}) {
    const injectedGlobals = options.injectedGlobals;
    this.createInjectedGlobals =
      typeof injectedGlobals === "function" ? injectedGlobals : () => injectedGlobals ?? {};
    this.protocolSafeProcess = options.protectProtocolStdio
      ? createProtocolSafeProcessFacade()
      : undefined;
    this.executor = new IifeContextExecutor();
    this.context = this.buildContext();
  }

  private buildContext(): Context {
    const timeouts = new Set<ReturnType<typeof setTimeout>>();
    const intervals = new Set<ReturnType<typeof setInterval>>();
    const scopedSetTimeout = (
      callback: (...args: unknown[]) => void,
      delay?: number,
      ...args: unknown[]
    ) => {
      const handle = setTimeout(() => {
        timeouts.delete(handle);
        callback(...args);
      }, delay);
      timeouts.add(handle);
      return handle;
    };
    const scopedClearTimeout = (handle: ReturnType<typeof setTimeout>) => {
      timeouts.delete(handle);
      clearTimeout(handle);
    };
    const scopedSetInterval = (
      callback: (...args: unknown[]) => void,
      delay?: number,
      ...args: unknown[]
    ) => {
      const handle = setInterval(callback, delay, ...args);
      intervals.add(handle);
      return handle;
    };
    const scopedClearInterval = (handle: ReturnType<typeof setInterval>) => {
      intervals.delete(handle);
      clearInterval(handle);
    };
    this.cleanupContextResources = () => {
      for (const handle of timeouts) clearTimeout(handle);
      for (const handle of intervals) clearInterval(handle);
      timeouts.clear();
      intervals.clear();
    };
    // console tees to the current sink (set before each run), while the original console is kept for debugging.
    const teeConsole = {
      log: (...args: unknown[]) => this.emit(args),
      info: (...args: unknown[]) => this.emit(args),
      warn: (...args: unknown[]) => this.emit(args),
      error: (...args: unknown[]) => this.emit(args),
      debug: (...args: unknown[]) => this.emit(args),
    };
    // Uses the current working directory as the require base.
    const req = createReplRequire(createRequire(`${process.cwd()}/`), this.protocolSafeProcess);
    const nodeReplApi = {
      cwd: process.cwd(),
      homeDir: homedir(),
      tmpDir: tmpdir(),
      requestMeta: {} as NodeReplRequestMeta,
      write: (text: string) => this.emit([text]),
      // Returns an image (e.g. a tab.screenshot result) to the model as an image content block; accepts bytes/base64/dataUrl.
      emitImage: (image: unknown) => this.emitImage(image),
      // SDK results must take the structured channel; otherwise the model's console.log would split image/image_ref into plain text,
      // and official CUA's precise frame check could not confirm the two blocks are still adjacent and unmodified.
      emitStructuredResult: (result: unknown) => this.emitStructuredResult(result),
      setResponseMeta: (meta: unknown) => this.setResponseMeta(meta),
    };
    this.nodeReplApi = nodeReplApi;
    const replGlobals: Record<PropertyKey, unknown> = {
      console: teeConsole,
      process: this.protocolSafeProcess ?? process,
      Buffer,
      URL,
      URLSearchParams,
      TextEncoder,
      TextDecoder,
      setTimeout: scopedSetTimeout,
      clearTimeout: scopedClearTimeout,
      setInterval: scopedSetInterval,
      clearInterval: scopedClearInterval,
      queueMicrotask,
      structuredClone,
      require: req,
      // Dynamically loads a module. An injected function instead of bare import(): import() inside vm needs the --experimental-vm-modules
      // startup flag (the agent is a packaged binary, awkward to add flags to); importModule passes straight to the host import(), no flag needed.
      // The model and the browser skill use standard await import("..."); the executor safely rewrites it to that loader by AST.
      importModule: (specifier: string) => this.importModule(specifier),
      nodeRepl: nodeReplApi,
      // Every kernel reset rebuilds the browser-client facade; the browser/tab bindings in the old context
      // must not drift across the reset into the new generation, keeping the new-session bootstrap boundary consistent.
      ...this.createInjectedGlobals(),
    };
    const context = createContext(replGlobals);
    // globalThis self-references, so the model can persist explicitly with globalThis.x = ... .
    runInContext("globalThis.globalThis = globalThis;", context);
    return context;
  }

  private emit(args: unknown[]): void {
    if (!this.currentSink) {
      return;
    }
    const text = args
      .map((a) => (typeof a === "string" ? a : (stringifyReplResult(a) ?? "undefined")))
      .join(" ");
    this.currentSink.write(text);
  }

  /**
   * Collects one image into this run's output (for formatModelContent to turn into an image content block for the model).
   * Accepts Uint8Array/Buffer/number[], a data URL, or { base64 | bytes, mimeType }.
   * Throws a TypeError on invalid input so the model sees the usage error directly.
   */
  private emitImage(image: unknown): void {
    if (!this.currentSink) {
      return;
    }
    const directBytes =
      (ArrayBuffer.isView(image) && !(image instanceof DataView)) || Array.isArray(image)
        ? (image as Uint8Array | number[])
        : null;
    const rec =
      directBytes !== null
        ? { bytes: directBytes }
        : ((image ?? {}) as {
            base64?: unknown;
            bytes?: unknown;
            dataUrl?: unknown;
            mimeType?: unknown;
          });
    let base64: string | null = null;
    let dataUrlMimeType: string | undefined;
    if (typeof rec.dataUrl === "string") {
      const match = /^data:([^;,]+);base64,(.+)$/u.exec(rec.dataUrl);
      if (match) {
        dataUrlMimeType = match[1];
        base64 = match[2];
      }
    } else if (typeof rec.base64 === "string" && rec.base64.length > 0) {
      base64 = rec.base64;
    } else if (rec.bytes != null) {
      try {
        base64 = Buffer.from(rec.bytes as Uint8Array | readonly number[]).toString("base64");
      } catch {
        base64 = null;
      }
    }
    if (!base64) {
      throw new TypeError(
        "nodeRepl.emitImage requires bytes, dataUrl, { base64 }, or { bytes }; e.g. emitImage(await tab.screenshot())",
      );
    }
    const mimeType =
      typeof rec.mimeType === "string" && rec.mimeType
        ? rec.mimeType
        : (dataUrlMimeType ?? "image/png");
    this.currentSink.images.push({ base64, mimeType });
  }

  private setResponseMeta(meta: unknown): void {
    if (!this.currentSink) return;
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
      throw new TypeError("nodeRepl.setResponseMeta requires a plain object");
    }
    Object.assign(this.currentSink.responseMeta, meta as Record<string, unknown>);
  }

  private emitStructuredResult(result: unknown): void {
    if (!this.currentSink) return;
    if (!result || typeof result !== "object" || Array.isArray(result)) {
      throw new TypeError("nodeRepl.emitStructuredResult requires a result object");
    }
    const candidate = result as { content?: unknown };
    if (!Array.isArray(candidate.content)) {
      throw new TypeError("nodeRepl.emitStructuredResult requires a content array");
    }
    for (const block of candidate.content) {
      if (!block || typeof block !== "object" || typeof (block as { type?: unknown }).type !== "string") {
        throw new TypeError("nodeRepl.emitStructuredResult content blocks require a type");
      }
    }
    this.currentSink.structuredResults.push(result as NodeReplStructuredResult);
  }

  /** The browser-client transport merges backend meta into the tool result within the same js run.*/
  mergeResponseMeta(meta: Record<string, unknown>): void {
    if (!this.currentSink) return;
    const currentSurface = this.currentSink.responseMeta["zcode/toolSurface"];
    const nextSurface = meta["zcode/toolSurface"];
    // The tool result must keep the last successful side effect's openTabIds/sessionEnded within the same cell. Spark does no
    // automatic preview, but later title/url/domSnapshot reads in the same cell must not overwrite the earlier action meta.
    if (
      currentSurface &&
      typeof currentSurface === "object" &&
      !Array.isArray(currentSurface) &&
      nextSurface &&
      typeof nextSurface === "object" &&
      !Array.isArray(nextSurface)
    ) {
      this.setResponseMeta({
        ...meta,
        "zcode/toolSurface": {
          ...(currentSurface as Record<string, unknown>),
          ...(nextSurface as Record<string, unknown>),
        },
      });
      return;
    }
    this.setResponseMeta(meta);
  }

  /** The browser transport records the raw images of the model's explicit screenshots, for emitImage results to map their source.*/
  recordBrowserScreenshot(image: NodeReplImage): void {
    if (!this.currentSink) return;
    this.currentSink.browserScreenshots.push(image);
  }

  /**
   * The CUA bridge records this call's target app identity from the broker response.
   *
   * Deliberately not put on the REPL globals (contrast write/emitImage/emitStructuredResult/setResponseMeta):
   * the tool card shows the App icon from it, and a model that could write it could claim it operated another app.
   */
  recordCuaAppIdentity(app: NodeReplCuaAppIdentity): void {
    if (!this.currentSink) return;
    this.currentSink.cuaApps.push(app);
  }

  /** Executes a piece of code; signal supports cancellation (timeout/stop).*/
  async run(
    code: string,
    options: {
      signal?: AbortSignal;
      requestMeta?: NodeReplRequestMeta;
      syncTimeoutMs?: number;
    } = {},
  ): Promise<NodeReplRunResult> {
    if (this.disposed) {
      return {
        logs: "",
        error: { name: "DisposedError", message: "REPL session disposed" },
      };
    }
    let buffer = "";
    const images: NodeReplImage[] = [];
    const browserScreenshots: NodeReplImage[] = [];
    const structuredResults: NodeReplStructuredResult[] = [];
    const responseMeta: Record<string, unknown> = {};
    const cuaApps: NodeReplCuaAppIdentity[] = [];
    if (this.nodeReplApi) {
      this.nodeReplApi.requestMeta = { ...options.requestMeta };
    }
    this.currentSink = {
      write: (text: string) => {
        buffer += (buffer ? "\n" : "") + text;
      },
      images,
      browserScreenshots,
      structuredResults,
      responseMeta,
      cuaApps,
    };
    try {
      // Execution is delegated to the executor (route B by default: instrument top-level declarations -> async-IIFE -> runInContext),
      // making top-level const/let/var/function/class persist across js calls (copied to globalThis).
      const value = await this.executor.run(
        code,
        this.context,
        options.signal,
        options.syncTimeoutMs,
      );
      return {
        result: stringifyReplResult(value),
        logs: buffer,
        ...(images.length > 0 ? { images } : {}),
        ...browserScreenshotIndexResult(images, browserScreenshots),
        ...(structuredResults.length > 0 ? { structuredResults } : {}),
        ...(Object.keys(responseMeta).length > 0 ? { responseMeta } : {}),
        ...latestCuaAppResult(cuaApps),
      };
    } catch (error) {
      // Note: an Error thrown inside the vm context belongs to a different realm; `instanceof Error` is false host-side.
      // So it is duck-extracted by error-like structure (name/message/stack fields) instead of wrapped in a new Error
      // (wrapping would turn message into "Error: boom" and lose the original message).
      const normalized = normalizeReplError(error);
      const mustResetKernel =
        normalized.name === "AbortError" ||
        normalized.name === "TimeoutError" ||
        normalized.message.includes("Script execution timed out");
      if (mustResetKernel && !this.disposed) {
        // Promise.race can only stop waiting; an old async continuation/timer may still keep
        // writing state on the same global. After cancellation or a VM timeout, the whole context is discarded and that generation's timers cleared;
        // later calls see only a fresh kernel and cannot observe late mutations.
        this.cleanupContextResources();
        this.context = this.buildContext();
        // Silently rebuilding the context would let the model keep calling the cleared browser/tab variables,
        // widening one timeout into a streak of ReferenceErrors. The error itself must expose the reset semantics and the recovery action.
        normalized.message = `${normalized.message}; kernel reset, all previous bindings were cleared; reinitialize browser/tab bindings before rerunning`;
      }
      return {
        logs: buffer,
        error: normalized,
        ...(images.length > 0 ? { images } : {}),
        ...browserScreenshotIndexResult(images, browserScreenshots),
        ...(structuredResults.length > 0 ? { structuredResults } : {}),
        ...(Object.keys(responseMeta).length > 0 ? { responseMeta } : {}),
        ...latestCuaAppResult(cuaApps),
      };
    } finally {
      this.currentSink = null;
      if (this.nodeReplApi) {
        this.nodeReplApi.requestMeta = {};
      }
    }
  }

  private async importModule(specifier: string): Promise<unknown> {
    if (this.protocolSafeProcess && PROCESS_MODULE_IDS.has(specifier)) {
      return { ...this.protocolSafeProcess, default: this.protocolSafeProcess };
    }
    return await import(specifier);
  }

  /** Releases resources.*/
  dispose(): void {
    this.disposed = true;
    this.cleanupContextResources();
    this.currentSink = null;
  }
}
