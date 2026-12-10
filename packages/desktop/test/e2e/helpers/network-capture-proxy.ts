/* eslint-disable max-lines -- the E2E capture proxy needs MITM, redaction, chunk timeline, SSE event parsing and artifact serialization maintained centrally; splitting would make the recording protocol harder to track. */
import { createPrivateKey, createPublicKey, X509Certificate } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { readdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { rootCertificates } from "node:tls";
import {
  SPARK_AGENT_CA_CERT_ENV_KEY,
  SPARK_HTTP_PROXY_ENV_KEY,
  SPARK_NO_PROXY_ENV_KEY,
} from "@spark/shared";
import { Proxy } from "http-mitm-proxy";
import type { IContext } from "http-mitm-proxy";
import { writeE2EJsonFileAtomically } from "./e2e-atomic-json-file.js";
import {
  redactE2ENetworkCaptureJson,
  redactE2ENetworkCaptureJsonText,
  sanitizeE2ENetworkCaptureHeaders,
  shouldRecordE2ENetworkResponseChunkTimeline,
} from "./e2e-network-capture-redaction.js";

const DEFAULT_RESPONSE_PREVIEW_BYTES = 64 * 1024;
const DEFAULT_RESPONSE_CHUNK_TIMELINE_BYTES = 8 * 1024 * 1024;
const DEFAULT_REQUEST_BODY_BYTES = 512 * 1024;
export const DEFAULT_E2E_NETWORK_CAPTURE_NO_PROXY = [
  "localhost",
  "127.0.0.1",
  "::1",
  "js.stripe.com",
  "zcode.z.ai",
  // The Plugin store's original icon CDN does not need to enter model request capture; direct connection also avoids Electron MITM certificates causing image fallback.
  "cdn-zcode.z.ai",
  "cdn.zcode-ai.com",
].join(",");
export interface E2ENetworkCaptureRecord {
  completedAt?: string;
  durationMs?: number;
  error?: string;
  host: string;
  id: string;
  method: string;
  path: string;
  protocol: "http" | "https";
  requestBodyBytes: number;
  requestBodyTruncated?: boolean;
  requestHeaders: Record<string, string>;
  requestJson?: unknown;
  requestTextPreview?: string;
  replay?: {
    closeMode?: "end" | "destroy";
    fixtureId?: string;
  };
  responseBodyBytes: number;
  responseBodyTruncated?: boolean;
  responseChunkTimeline?: E2ENetworkResponseChunk[];
  responseChunkTimelineTruncated?: boolean;
  responseEvents?: E2ENetworkCaptureResponseEvent[];
  responseHeaders: Record<string, string>;
  responseTextPreview?: string;
  startedAt: string;
  status: "pending" | "complete" | "error";
  statusCode?: number;
  statusMessage?: string;
  url: string;
}

export interface E2ENetworkResponseChunk {
  base64: string;
  byteLength: number;
  offsetMs: number;
}

export interface E2ENetworkCaptureResponseEvent {
  byteLength: number;
  offsetMs: number;
  partial?: boolean;
  sequence: number;
  text: string;
}

export interface E2ENetworkCaptureArtifact {
  generatedAt: string;
  proxy: {
    caCertPath: string;
    host: string;
    port: number;
    proxyUrl: string;
  };
  records: E2ENetworkCaptureRecord[];
  version: 1;
}

export interface E2ENetworkCaptureProxy {
  artifactPath: string;
  caCertPath: string;
  env: Record<string, string>;
  proxyUrl: string;
  stop(): Promise<void>;
}

interface StartNetworkCaptureProxyOptions {
  artifactPath: string;
  caDir: string;
  host?: string;
  port?: number;
  requestBodyLimitBytes?: number;
  responseChunkTimelineLimitBytes?: number;
  responsePreviewLimitBytes?: number;
  recordResponseChunkTimeline?: boolean;
  responseMocks?: readonly E2ENetworkCaptureResponseMock[];
  requestRedirects?: readonly { host: string; path: string; targetUrl: string }[];
}

export interface E2ENetworkCaptureResponseMock {
  /** Case-local replay may pick a fixed response by request body, still going through the real HTTPS/auth/SDK path. */
  body: string | ((requestBody: string) => string);
  headers?: Record<string, string> | ((requestBody: string) => Record<string, string>);
  host?: string;
  method?: string;
  path: string;
  statusCode?: number;
  statusMessage?: string;
}

interface MutableCaptureRecord extends E2ENetworkCaptureRecord {
  requestChunks: Buffer[];
  responseChunkTimelineBytes: number;
  responseChunks: Buffer[];
  responseSseBuffer: string;
  responseSseStartedAtMs?: number;
}

export async function startE2ENetworkCaptureProxy(
  options: StartNetworkCaptureProxyOptions,
): Promise<E2ENetworkCaptureProxy> {
  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? 0;
  const caDir = resolve(options.caDir);
  const artifactPath = resolve(options.artifactPath);
  const requestBodyLimitBytes = options.requestBodyLimitBytes ?? DEFAULT_REQUEST_BODY_BYTES;
  const recordResponseChunkTimeline = options.recordResponseChunkTimeline ?? false;
  const responseChunkTimelineLimitBytes =
    options.responseChunkTimelineLimitBytes ?? DEFAULT_RESPONSE_CHUNK_TIMELINE_BYTES;
  const responsePreviewLimitBytes =
    options.responsePreviewLimitBytes ?? DEFAULT_RESPONSE_PREVIEW_BYTES;
  await removeUnusableE2ENetworkCaptureLeafCertificates(caDir);
  const records = new Map<string, MutableCaptureRecord>();
  const order: string[] = [];
  const proxy = new Proxy();
  let artifactWriteQueue = Promise.resolve();

  const writeArtifact = () => {
    const artifact = {
      generatedAt: new Date().toISOString(),
      proxy: {
        caCertPath: join(caDir, "certs", "ca.pem"),
        host,
        port: proxy.httpPort,
        proxyUrl: buildProxyUrl(host, proxy.httpPort),
      },
      records: order
        .map((id) => records.get(id))
        .filter((record): record is MutableCaptureRecord => Boolean(record))
        .map(serializeRecord),
      version: 1,
    } satisfies E2ENetworkCaptureArtifact;
    // Proxy hooks cannot await file IO; snapshots are serially queued and explicitly flushed at boundaries.
    // A single evidence write failure only logs a warn and must not block the real provider network callback in reverse.
    artifactWriteQueue = artifactWriteQueue
      .catch(() => undefined)
      .then(() => writeE2EJsonFileAtomically(artifactPath, artifact))
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(`[e2e-network-capture] artifact write failed: ${message}`);
      });
  };

  proxy.onError((ctx, error, errorKind) => {
    const message = [errorKind, error instanceof Error ? error.message : String(error)]
      .filter(Boolean)
      .join(": ");
    markContextError(ctx, message || "network proxy error");
    writeArtifact();
  });

  proxy.onRequest((ctx, callback) => {
    const record = createRecord(ctx);
    records.set(record.id, record);
    order.push(record.id);
    tagContext(ctx, record.id);
    writeArtifact();

    ctx.onRequestData((requestCtx, chunk, dataCallback) => {
      const current = recordForContext(requestCtx);
      if (current) {
        current.requestBodyBytes += chunk.length;
        appendLimitedChunk(current.requestChunks, chunk, requestBodyLimitBytes);
      }
      dataCallback(null, chunk);
    });

    ctx.onRequestEnd((requestCtx, endCallback) => {
      const current = recordForContext(requestCtx);
      if (current) {
        applyRequestBody(current, requestBodyLimitBytes);
        writeArtifact();
      }
      endCallback();
    });

    ctx.onResponse((responseCtx, responseCallback) => {
      applyResponseHeaders(responseCtx);
      writeArtifact();
      responseCallback();
    });

    ctx.onResponseData((responseCtx, chunk, dataCallback) => {
      const current = recordForContext(responseCtx);
      if (current) {
        current.responseBodyBytes += chunk.length;
        appendLimitedChunk(current.responseChunks, chunk, responsePreviewLimitBytes);
        // Fix reason: some APIs' JSON responses contain key ciphertext; if the raw base64 chunk were recorded,
        // key material would bypass to disk even with the text preview redacted. The chunk timeline only serves SSE replay.
        if (
          shouldRecordE2ENetworkResponseChunkTimeline(
            recordResponseChunkTimeline,
            current.responseHeaders,
          )
        ) {
          appendResponseTimelineChunk(current, chunk, responseChunkTimelineLimitBytes);
        }
        appendSseResponseEvents(current, chunk);
      }
      dataCallback(null, chunk);
    });

    ctx.onResponseEnd((responseCtx, endCallback) => {
      const current = recordForContext(responseCtx);
      if (current) {
        applyResponseHeaders(responseCtx);
        current.status = "complete";
        current.completedAt = new Date().toISOString();
        current.durationMs = durationMs(current.startedAt, current.completedAt);
        flushPartialSseResponseEvent(current);
        applyResponsePreview(current, responsePreviewLimitBytes);
        writeArtifact();
      }
      endCallback();
    });

    const redirect = options.requestRedirects?.find(
      (route) => route.host === record.host && route.path === new URL(record.url).pathname,
    );
    if (redirect) {
      // Account cases still request the real HTTPS address; the test proxy only changes the downstream target, letting the controlled stream pass chunk by chunk through the original capture chain.
      // A fixed mock body ends the turn early, leaving queued operations with no observable running window at all.
      const target = new URL(redirect.targetUrl);
      ctx.isSSL = target.protocol === "https:";
      const requestOptions = ctx.proxyToServerRequestOptions;
      if (!requestOptions) {
        callback(new Error("E2E replay redirect missing upstream request options"));
        return;
      }
      Object.assign(requestOptions, {
        host: target.hostname,
        port: target.port || (ctx.isSSL ? 443 : 80),
        path: `${target.pathname}${target.search}`,
        agent: undefined,
        headers: { ...requestOptions.headers, host: target.host },
      });
      callback();
      return;
    }

    const mockResponse = findResponseMock(record, options.responseMocks);
    if (mockResponse) {
      serveResponseMock(ctx, record, mockResponse);
      return;
    }

    callback();
  });

  await new Promise<void>((resolveStart, rejectStart) => {
    proxy.listen(
      {
        host,
        keepAlive: true,
        port: requestedPort,
        sslCaDir: caDir,
      },
      (error?: Error | null) => {
        if (error) {
          rejectStart(error);
          return;
        }
        resolveStart();
      },
    );
  });

  const caCertPath = join(caDir, "certs", "ca.pem");
  if (!existsSync(caCertPath)) {
    throw new Error(`E2E network capture CA was not generated: ${caCertPath}`);
  }
  const caBundlePath = writeCombinedCaBundle(caDir, caCertPath);

  writeArtifact();
  await artifactWriteQueue;

  const proxyUrl = buildProxyUrl(host, proxy.httpPort);
  const env = buildProxyEnv(proxyUrl, caCertPath, caBundlePath);

  return {
    artifactPath,
    caCertPath,
    env,
    proxyUrl,
    async stop() {
      proxy.close();
      writeArtifact();
      await artifactWriteQueue;
    },
  };

  function recordForContext(ctx: IContext): MutableCaptureRecord | undefined {
    const id = stringValue(ctx.tags?.zcodeCaptureId) ?? ctx.uuid;
    return records.get(id);
  }

  function markContextError(ctx: IContext | null, message: string) {
    if (!ctx) {
      return;
    }
    const current = recordForContext(ctx);
    if (!current) {
      return;
    }
    current.status = "error";
    current.error = message;
    current.completedAt = new Date().toISOString();
    current.durationMs = durationMs(current.startedAt, current.completedAt);
  }

  function applyResponseHeaders(ctx: IContext) {
    const current = recordForContext(ctx);
    if (!current || !ctx.serverToProxyResponse) {
      return;
    }
    current.statusCode = ctx.serverToProxyResponse.statusCode;
    current.statusMessage = ctx.serverToProxyResponse.statusMessage;
    current.responseHeaders = sanitizeE2ENetworkCaptureHeaders(ctx.serverToProxyResponse.headers);
  }

  function findResponseMock(
    record: E2ENetworkCaptureRecord,
    responseMocks: readonly E2ENetworkCaptureResponseMock[] | undefined,
  ) {
    const requestUrl = new URL(record.url);
    return responseMocks?.find(
      (mock) =>
        (mock.host === undefined || mock.host === requestUrl.host) &&
        (mock.method === undefined || mock.method === record.method) &&
        mock.path === requestUrl.pathname,
    );
  }

  function serveResponseMock(
    ctx: IContext,
    record: MutableCaptureRecord,
    mock: E2ENetworkCaptureResponseMock,
  ) {
    const requestChunks: Buffer[] = [];
    let requestBodyBytes = 0;
    const finish = () => {
      applyMockRequestBody(record, requestChunks, requestBodyBytes, requestBodyLimitBytes);

      const requestBody = Buffer.concat(requestChunks).toString("utf8");
      const body = Buffer.from(
        typeof mock.body === "function" ? mock.body(requestBody) : mock.body,
        "utf-8",
      );
      const responseHeaders = {
        "content-length": String(body.length),
        "content-type": "application/json; charset=utf-8",
        connection: "close",
        // Fix reason: the same model endpoint handles both ordinary JSON titles and SSE; a fixed response header breaks SDK parsing.
        ...(typeof mock.headers === "function" ? mock.headers(requestBody) : mock.headers),
      };
      ctx.proxyToClientResponse.writeHead(mock.statusCode ?? 200, responseHeaders);
      ctx.proxyToClientResponse.end(body);

      record.responseBodyBytes = body.length;
      record.responseHeaders = sanitizeE2ENetworkCaptureHeaders(responseHeaders);
      record.responseTextPreview = redactE2ENetworkCaptureJsonText(body.toString("utf-8"));
      record.status = "complete";
      record.statusCode = mock.statusCode ?? 200;
      record.statusMessage = mock.statusMessage ?? "OK";
      record.completedAt = new Date().toISOString();
      record.durationMs = durationMs(record.startedAt, record.completedAt);
      writeArtifact();
    };

    // Without callback() being called, http-mitm-proxy does not consume the request stream for us; drain actively,
    // avoiding the client stalling on backpressure while sending the control plane POST body.
    ctx.clientToProxyRequest.on("data", (chunk: Buffer) => {
      requestBodyBytes += chunk.length;
      appendLimitedChunk(requestChunks, chunk, requestBodyLimitBytes);
    });
    ctx.clientToProxyRequest.once("end", finish);
    ctx.clientToProxyRequest.resume();
  }
}

function applyMockRequestBody(
  record: MutableCaptureRecord,
  chunks: Buffer[],
  bodyBytes: number,
  limitBytes: number,
) {
  record.requestBodyBytes = bodyBytes;
  record.requestBodyTruncated = bodyBytes > limitBytes;
  const body = Buffer.concat(chunks);
  if (body.length === 0) {
    return;
  }
  const text = body.toString("utf-8");
  try {
    record.requestJson = redactE2ENetworkCaptureJson(JSON.parse(text));
  } catch {
    record.requestTextPreview = text;
  }
}

export async function removeUnusableE2ENetworkCaptureLeafCertificates(
  caDir: string,
  now = new Date(),
): Promise<void> {
  const certsDir = join(caDir, "certs");
  let certificateNames: string[];
  try {
    certificateNames = await readdir(certsDir);
  } catch (error) {
    if (isFileSystemError(error, "ENOENT")) {
      return;
    }
    throw error;
  }

  await Promise.all(
    certificateNames
      .filter((name) => name.endsWith(".pem") && name !== "ca.pem" && name !== "ca-bundle.pem")
      .map(async (name) => {
        const certificatePath = join(certsDir, name);
        const host = name.slice(0, -".pem".length);
        const privateKeyPath = join(caDir, "keys", `${host}.key`);
        let usable = false;
        try {
          const certificate = new X509Certificate(await readFile(certificatePath, "utf8"));
          const certificatePublicKey = certificate.publicKey.export({
            format: "der",
            type: "spki",
          });
          const privateKeyPublicKey = createPublicKey(
            createPrivateKey(await readFile(privateKeyPath)),
          ).export({
            format: "der",
            type: "spki",
          });
          usable =
            Date.parse(certificate.validFrom) <= now.getTime() &&
            Date.parse(certificate.validTo) > now.getTime() &&
            certificatePublicKey.equals(privateKeyPublicKey);
        } catch {
          usable = false;
        }
        if (usable) {
          return;
        }

        // Fix reason: http-mitm-proxy reuses domain leaf certificates for a long time, and after expiry or an interrupted concurrent generation it may still
        // leaving a certificate/private key mismatch; delete the unusable leaf so the next CONNECT regenerates it under the existing CA.
        await Promise.all([
          rm(certificatePath, { force: true }),
          rm(privateKeyPath, { force: true }),
          rm(join(caDir, "keys", `${host}.public.key`), { force: true }),
        ]);
      }),
  );
}

function isFileSystemError(error: unknown, code: string): boolean {
  return Boolean(
    error &&
    typeof error === "object" &&
    "code" in error &&
    (error as { code?: unknown }).code === code,
  );
}

function createRecord(ctx: IContext): MutableCaptureRecord {
  const requestUrl = buildRequestUrl(ctx);
  return {
    host: requestUrl.host,
    id: ctx.uuid,
    method: ctx.clientToProxyRequest.method ?? "GET",
    path: requestUrl.pathname + requestUrl.search,
    protocol: ctx.isSSL ? "https" : "http",
    requestBodyBytes: 0,
    requestChunks: [],
    requestHeaders: sanitizeE2ENetworkCaptureHeaders(ctx.clientToProxyRequest.headers),
    responseBodyBytes: 0,
    responseChunkTimelineBytes: 0,
    responseChunks: [],
    responseSseBuffer: "",
    responseHeaders: {},
    startedAt: new Date().toISOString(),
    status: "pending",
    url: requestUrl.toString(),
  };
}

function appendSseResponseEvents(record: MutableCaptureRecord, chunk: Buffer) {
  if (!isSseResponse(record)) {
    return;
  }

  // Fix reason: SSE automation needs stable event semantics and relative times; TCP chunk boundaries are not reproducible.
  // Here text is accumulated and complete events are emitted on the SSE blank-line separator.
  if (record.responseSseStartedAtMs === undefined) {
    record.responseSseStartedAtMs = Date.now();
  }
  record.responseSseBuffer += chunk.toString("utf-8");
  drainCompleteSseEvents(record, false);
}

function flushPartialSseResponseEvent(record: MutableCaptureRecord) {
  if (!isSseResponse(record) || record.responseSseBuffer.length === 0) {
    return;
  }
  drainCompleteSseEvents(record, true);
}

function drainCompleteSseEvents(record: MutableCaptureRecord, flushPartial: boolean) {
  while (record.responseSseBuffer.length > 0) {
    const boundary = findSseEventBoundary(record.responseSseBuffer);
    if (!boundary) {
      if (flushPartial) {
        pushSseEvent(record, record.responseSseBuffer, true);
        record.responseSseBuffer = "";
      }
      return;
    }

    const text = record.responseSseBuffer.slice(0, boundary.endIndex);
    record.responseSseBuffer = record.responseSseBuffer.slice(boundary.endIndex);
    pushSseEvent(record, text, false);
  }
}

function pushSseEvent(record: MutableCaptureRecord, text: string, partial: boolean) {
  const startedAtMs = record.responseSseStartedAtMs ?? Date.now();
  record.responseEvents ??= [];
  record.responseEvents.push({
    byteLength: Buffer.byteLength(text, "utf-8"),
    offsetMs: Math.max(0, Date.now() - startedAtMs),
    ...(partial ? { partial: true } : {}),
    sequence: record.responseEvents.length,
    text,
  });
}

function findSseEventBoundary(text: string): { endIndex: number } | null {
  const candidates = ["\r\n\r\n", "\n\n", "\r\r"]
    .map((separator) => {
      const index = text.indexOf(separator);
      return index < 0 ? null : { endIndex: index + separator.length };
    })
    .filter((candidate): candidate is { endIndex: number } => Boolean(candidate))
    .sort((left, right) => left.endIndex - right.endIndex);
  return candidates[0] ?? null;
}

function isSseResponse(record: Pick<E2ENetworkCaptureRecord, "responseHeaders">): boolean {
  return (
    record.responseHeaders["content-type"]?.toLowerCase().includes("text/event-stream") ?? false
  );
}

function tagContext(ctx: IContext, id: string) {
  // Fix reason: one http-mitm-proxy request flows across multiple callback stages, and e2e needs a
  // stable id to merge request/response data into the same artifact record.
  const tags = (ctx.tags ?? {}) as IContext["tags"] & { zcodeCaptureId?: string };
  tags.zcodeCaptureId = id;
  ctx.tags = tags;
}

function buildRequestUrl(ctx: IContext): URL {
  const rawUrl = ctx.clientToProxyRequest.url ?? "/";
  if (/^https?:\/\//i.test(rawUrl)) {
    return new URL(rawUrl);
  }

  const protocol = ctx.isSSL ? "https" : "http";
  const host = stringValue(ctx.clientToProxyRequest.headers.host) ?? "unknown.local";
  const path = rawUrl.startsWith("/") ? rawUrl : `/${rawUrl}`;
  return new URL(`${protocol}://${host}${path}`);
}

function applyRequestBody(record: MutableCaptureRecord, limitBytes: number) {
  const body = Buffer.concat(record.requestChunks);
  record.requestBodyTruncated = record.requestBodyBytes > limitBytes;
  if (body.length === 0) {
    return;
  }

  const text = body.toString("utf-8");
  try {
    record.requestJson = redactE2ENetworkCaptureJson(JSON.parse(text));
  } catch {
    record.requestTextPreview = text;
  }
}

function applyResponsePreview(record: MutableCaptureRecord, limitBytes: number) {
  const body = Buffer.concat(record.responseChunks);
  record.responseBodyTruncated = record.responseBodyBytes > limitBytes;
  if (body.length > 0) {
    record.responseTextPreview = redactE2ENetworkCaptureJsonText(body.toString("utf-8"));
  }
}

function appendLimitedChunk(chunks: Buffer[], chunk: Buffer, limitBytes: number) {
  const currentBytes = chunks.reduce((total, item) => total + item.length, 0);
  if (currentBytes >= limitBytes) {
    return;
  }
  const remaining = limitBytes - currentBytes;
  chunks.push(chunk.length > remaining ? chunk.subarray(0, remaining) : Buffer.from(chunk));
}

function appendResponseTimelineChunk(
  record: MutableCaptureRecord,
  chunk: Buffer,
  limitBytes: number,
) {
  if (!record.responseChunkTimeline) {
    record.responseChunkTimeline = [];
  }

  if (record.responseChunkTimelineBytes >= limitBytes) {
    record.responseChunkTimelineTruncated = true;
    return;
  }

  const remainingBytes = limitBytes - record.responseChunkTimelineBytes;
  const storedChunk = chunk.length > remainingBytes ? chunk.subarray(0, remainingBytes) : chunk;
  record.responseChunkTimeline.push({
    base64: Buffer.from(storedChunk).toString("base64"),
    byteLength: chunk.length,
    offsetMs: Math.max(0, Date.now() - Date.parse(record.startedAt)),
  });
  record.responseChunkTimelineBytes += storedChunk.length;

  if (storedChunk.length < chunk.length) {
    record.responseChunkTimelineTruncated = true;
  }
}

function serializeRecord(record: MutableCaptureRecord): E2ENetworkCaptureRecord {
  const {
    requestChunks: _requestChunks,
    responseChunkTimelineBytes: _responseChunkTimelineBytes,
    responseChunks: _responseChunks,
    responseSseBuffer: _responseSseBuffer,
    responseSseStartedAtMs: _responseSseStartedAtMs,
    ...serialized
  } = record;
  return serialized;
}

function writeCombinedCaBundle(caDir: string, caCertPath: string): string {
  const caBundlePath = join(caDir, "certs", "ca-bundle.pem");
  const configuredCaFiles = [
    ...new Set(
      [process.env.NODE_EXTRA_CA_CERTS, process.env.SSL_CERT_FILE]
        .map((path) => path?.trim())
        .filter((path): path is string => Boolean(path)),
    ),
  ].filter((path) => existsSync(path));
  const certificates = [
    ...rootCertificates,
    ...configuredCaFiles.map((path) => readFileSync(path, "utf-8")),
    readFileSync(caCertPath, "utf-8"),
  ];

  // Fix reason: writing only the MITM CA into SSL_CERT_FILE would override Node's public root certificates,
  // and the capture proxy visiting real upstreams afterwards would misreport self-signed certificate in certificate chain.
  writeFileSync(
    caBundlePath,
    `${certificates.map((certificate) => certificate.trim()).join("\n")}\n`,
    "utf-8",
  );
  return caBundlePath;
}

function buildProxyEnv(
  proxyUrl: string,
  caCertPath: string,
  caBundlePath: string,
): Record<string, string> {
  const noProxy = DEFAULT_E2E_NETWORK_CAPTURE_NO_PROXY;
  return {
    ALL_PROXY: proxyUrl,
    all_proxy: proxyUrl,
    CURL_CA_BUNDLE: caBundlePath,
    GIT_SSL_CAINFO: caBundlePath,
    HTTPS_PROXY: proxyUrl,
    https_proxy: proxyUrl,
    HTTP_PROXY: proxyUrl,
    http_proxy: proxyUrl,
    NODE_EXTRA_CA_CERTS: caBundlePath,
    NO_PROXY: noProxy,
    no_proxy: noProxy,
    REQUESTS_CA_BUNDLE: caBundlePath,
    SSL_CERT_FILE: caBundlePath,
    // Bugfix: agent provider fetch filters the standard HTTP_PROXY/HTTPS_PROXY and only honors
    // Spark's explicit network egress config; otherwise real model requests would connect upstream directly and the capture artifact would be empty.
    [SPARK_AGENT_CA_CERT_ENV_KEY]: caCertPath,
    [SPARK_HTTP_PROXY_ENV_KEY]: proxyUrl,
    [SPARK_NO_PROXY_ENV_KEY]: noProxy,
  };
}

function buildProxyUrl(host: string, port: number): string {
  return `http://${host}:${port}`;
}

function durationMs(startedAt: string, completedAt: string): number {
  return Math.max(0, Date.parse(completedAt) - Date.parse(startedAt));
}

function stringValue(value: string | string[] | number | undefined): string | undefined {
  if (Array.isArray(value)) {
    return value[0];
  }
  if (value === undefined) {
    return undefined;
  }
  return String(value);
}
