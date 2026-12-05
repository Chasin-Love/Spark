import { basename, join } from "node:path";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";

import type {
  ApiClient,
  CreateFeedbackTicketInput,
  FeedbackDeviceInfo,
  FeedbackTicketDetail,
} from "@spark/shared";
import {
  buildRuntimeSparkApiUrl,
  SPARK_BUILD_TIME,
  SPARK_COMMIT,
  SPARK_VERSION,
} from "@spark/shared";
import { Emitter } from "@spark/rpc";
import { arch, platform, release, type as osType } from "node:os";

import type { LocalCredentialService } from "../credential/credentialService.js";
import type { IOAuthService } from "../oauth/oauth.js";
import type { FeedbackUploadProgress, IFeedbackService } from "./feedback.js";
import {
  FeedbackHttpClient,
  FeedbackUploadCanceledError,
  isFeedbackAccessTokenInvalidError,
} from "./feedbackHttpClient.js";
import { cleanupLogArchive, prepareCompactLogArchive } from "./compactLogArchive.js";
import { getFeedbackAttachmentDir } from "../paths.js";

const SPARK_JWT_TOKEN_KEY = "zcodejwttoken";
const FEEDBACK_ACCESS_TOKEN_KEY = "zcodefeedbackaccesstoken";

export interface CreateFeedbackServiceOptions {
  credentialService: Pick<LocalCredentialService, "load" | "saveIfAbsent" | "deleteIfEquals">;
  oauthService: IOAuthService;
  apiClient: ApiClient;
  apiBaseUrl?: string;
  createFullLogArchive?: (
    sourceDir: string,
    options?: {
      onProgress?: (event: { processedBytes: number; totalBytes: number }) => void;
    },
  ) => Promise<{ path: string; size: number }>;
  revealPath?: (path: string) => Promise<void>;
}

interface FeedbackRequestAuth {
  headers: Record<string, string>;
  /** The access token used by anonymous requests; login requests have none. */
  accessToken?: string;
}

function userRequestAuth(jwtToken: string): FeedbackRequestAuth {
  return { headers: { Authorization: `Bearer ${jwtToken}` } };
}

function anonymousRequestAuth(accessToken: string): FeedbackRequestAuth {
  return { headers: { "X-Feedback-AccessToken": accessToken }, accessToken };
}

function resolveApiBaseUrl(explicit?: string): string {
  return (
    explicit?.trim() ||
    process.env.SPARK_FEEDBACK_API_BASE?.trim() ||
    buildRuntimeSparkApiUrl(process.env, "/api/v1")
  );
}

function buildDeviceSnapshot(): FeedbackDeviceInfo {
  return {
    appVersion: SPARK_VERSION,
    buildCommitId: SPARK_COMMIT,
    buildTime: SPARK_BUILD_TIME,
    nodeVersion: process.version,
    osType: osType(),
    osPlatform: platform(),
    osRelease: release(),
    // node:os.version() on macOS is the full Darwin kernel string, and exceeding the backend os_version VARCHAR(64) would fail the database write.
    osVersion: release(),
    osArch: arch(),
  };
}

export function createFeedbackService(options: CreateFeedbackServiceOptions): IFeedbackService {
  const httpClient = new FeedbackHttpClient({
    baseUrl: resolveApiBaseUrl(options.apiBaseUrl),
    apiClient: options.apiClient,
  });
  const uploadProgressEmitters = new Map<string, Emitter<FeedbackUploadProgress>>();
  const activeUploadControllers = new Map<string, AbortController>();
  const activeCreateControllers = new Map<string, AbortController>();

  async function loadCredential(key: string): Promise<string | undefined> {
    return (await options.credentialService.load(key))?.trim() || undefined;
  }

  // When logged in, carry only the JWT; when not logged in, carry only the access token. When neither exists the caller must not send a request:
  // the server would treat a request without credentials as a legacy identity by X-Device-Mid in the common params.
  async function loadRequestAuth(): Promise<FeedbackRequestAuth | undefined> {
    const jwtToken = await loadCredential(SPARK_JWT_TOKEN_KEY);
    if (jwtToken) {
      return userRequestAuth(jwtToken);
    }
    const accessToken = await loadCredential(FEEDBACK_ACCESS_TOKEN_KEY);
    return accessToken ? anonymousRequestAuth(accessToken) : undefined;
  }

  async function requireRequestAuth(): Promise<FeedbackRequestAuth> {
    const auth = await loadRequestAuth();
    if (!auth) {
      throw new Error("Missing feedback credential");
    }
    return auth;
  }

  // Request only on anonymous submission. Issuing belongs to this creation, and times out and cancels together with it, and is not merged into a shared request in-process:
  // a shared request once caused a cancelled creation to never finish when issuing hung, and later submissions also reused the same hung request.
  // Concurrent requests from the same process or several Host processes all converge to the same access token through "write only if absent" inside the credential file lock.
  async function ensureAccessToken(signal: AbortSignal): Promise<string> {
    const stored = await loadCredential(FEEDBACK_ACCESS_TOKEN_KEY);
    if (stored) return stored;
    const issued = await httpClient.issueAccessToken(signal);
    return options.credentialService.saveIfAbsent(FEEDBACK_ACCESS_TOKEN_KEY, issued);
  }

  // Discard only when the server explicitly judges the access token invalid; network errors and the like must not discard it, otherwise the anonymous identity is lost for no reason.
  async function discardRejectedAccessToken(
    auth: FeedbackRequestAuth,
    error: unknown,
  ): Promise<void> {
    if (auth.accessToken && isFeedbackAccessTokenInvalidError(error)) {
      await options.credentialService.deleteIfEquals(FEEDBACK_ACCESS_TOKEN_KEY, auth.accessToken);
    }
  }

  async function sendWithAuth<T>(
    auth: FeedbackRequestAuth,
    send: (authHeaders: Record<string, string>) => Promise<T>,
  ): Promise<T> {
    try {
      return await send(auth.headers);
    } catch (error) {
      await discardRejectedAccessToken(auth, error);
      throw error;
    }
  }

  async function createTicket(
    input: CreateFeedbackTicketInput,
    signal: AbortSignal,
  ): Promise<FeedbackTicketDetail> {
    const jwtToken = await loadCredential(SPARK_JWT_TOKEN_KEY);
    if (jwtToken) {
      return httpClient.create(input, userRequestAuth(jwtToken).headers, { signal });
    }
    const auth = anonymousRequestAuth(await ensureAccessToken(signal));
    try {
      return await httpClient.create(input, auth.headers, { signal });
    } catch (error) {
      if (!isFeedbackAccessTokenInvalidError(error)) {
        throw error;
      }
      // The server rejected at the authentication stage and the ticket was not yet created; after discarding the invalid value, request once more and then retry, which will not create a duplicate ticket.
      await discardRejectedAccessToken(auth, error);
      return sendWithAuth(anonymousRequestAuth(await ensureAccessToken(signal)), (authHeaders) =>
        httpClient.create(input, authHeaders, { signal }),
      );
    }
  }

  function getUploadProgressEmitter(id: string): Emitter<FeedbackUploadProgress> {
    const current = uploadProgressEmitters.get(id);
    if (current) return current;
    const emitter = new Emitter<FeedbackUploadProgress>({
      onDidRemoveLastListener: () => {
        uploadProgressEmitters.delete(id);
        emitter.dispose();
      },
    });
    uploadProgressEmitters.set(id, emitter);
    return emitter;
  }

  return {
    create: async (input, createOptions) => {
      const device = input.device ?? buildDeviceSnapshot();
      const operationId = createOptions?.operationId?.trim();
      const controller = new AbortController();
      if (operationId) {
        // When the UI cancels ticket creation it cannot merely close the dialog; the host needs to be able to find the current HTTP request by operationId
        // and abort it, avoiding "Connecting to the feedback service" hanging forever.
        activeCreateControllers.get(operationId)?.abort();
        activeCreateControllers.set(operationId, controller);
      }
      try {
        return await createTicket({ ...input, device }, controller.signal);
      } finally {
        if (operationId && activeCreateControllers.get(operationId) === controller) {
          activeCreateControllers.delete(operationId);
        }
      }
    },
    cancelCreate: async (operationId) => {
      const key = operationId.trim();
      if (!key) return;
      activeCreateControllers.get(key)?.abort();
    },
    list: async (query) => {
      const auth = await loadRequestAuth();
      if (!auth) {
        // Not logged in and never submitted anonymously: there is no identity to query, and no access token is requested just to view the list.
        return { items: [], total: 0 };
      }
      return sendWithAuth(auth, (authHeaders) => httpClient.list(query ?? {}, authHeaders));
    },
    get: async (id) =>
      sendWithAuth(await requireRequestAuth(), (authHeaders) => httpClient.get(id, authHeaders)),
    comment: async (id, body) =>
      sendWithAuth(await requireRequestAuth(), (authHeaders) =>
        httpClient.comment(id, body, authHeaders),
      ),
    uploadAttachment: async (id, kind, file) => {
      const auth = await requireRequestAuth();
      const filename = file.filename ?? basename(file.path);
      const contentType = file.contentType ?? (kind === "image" ? "image/png" : "application/zip");
      return sendWithAuth(auth, (authHeaders) =>
        httpClient.uploadFile(id, kind, file.path, filename, contentType, {
          authHeaders,
          messageId: file.messageId,
        }),
      );
    },
    uploadAttachmentWithProgress: async (id, kind, file, progressId) => {
      const auth = await requireRequestAuth();
      const filename = file.filename ?? basename(file.path);
      const contentType = file.contentType ?? (kind === "image" ? "image/png" : "application/zip");
      const emitter = getUploadProgressEmitter(progressId);
      emitter.fire({
        id: progressId,
        phase: "preparing",
        uploadedBytes: 0,
        totalBytes: 0,
      });
      const controller = new AbortController();
      activeUploadControllers.set(progressId, controller);
      return sendWithAuth(auth, (authHeaders) =>
        httpClient.uploadFile(id, kind, file.path, filename, contentType, {
          authHeaders,
          messageId: file.messageId,
          signal: controller.signal,
          onUploadProgress: (event) => {
            emitter.fire({
              id: progressId,
              phase: event.uploadedBytes >= event.totalBytes ? "complete" : "uploading",
              uploadedBytes: event.uploadedBytes,
              totalBytes: event.totalBytes,
            });
          },
        }),
      )
        .catch((error) => {
          if (error instanceof FeedbackUploadCanceledError) {
            emitter.fire({
              id: progressId,
              phase: "canceled",
              uploadedBytes: 0,
              totalBytes: 0,
            });
          }
          throw error;
        })
        .finally(() => {
          activeUploadControllers.delete(progressId);
        });
    },
    cancelUpload: async (progressId) => {
      activeUploadControllers.get(progressId)?.abort();
    },
    onDynamicUploadProgress: (id) => getUploadProgressEmitter(id).event,
    uploadAttachmentData: async (id, kind, file) => {
      const auth = await requireRequestAuth();
      const attachmentRootDir = getFeedbackAttachmentDir();
      await mkdir(attachmentRootDir, { recursive: true });
      const tempDir = await mkdtemp(join(attachmentRootDir, "attachment-"));
      // The attachment name comes from the renderer and must not be used as a local relative path.
      const filename = basename(file.filename.replaceAll("\\", "/")) || "attachment";
      const tempPath = join(tempDir, "content");
      try {
        await writeFile(tempPath, Buffer.from(file.dataBase64, "base64"));
        return await sendWithAuth(auth, (authHeaders) =>
          httpClient.uploadFile(id, kind, tempPath, filename, file.contentType, {
            authHeaders,
            messageId: file.messageId,
          }),
        );
      } finally {
        await rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
    },
    attachLogsFromExport: async (id, attachOptions) => {
      const auth = await requireRequestAuth();
      const archive = await prepareCompactLogArchive({
        full: attachOptions?.full,
        createFullArchive: options.createFullLogArchive,
      });
      try {
        return await sendWithAuth(auth, (authHeaders) =>
          httpClient.uploadFile(
            id,
            "log",
            archive.path,
            basename(archive.path),
            "application/zip",
            {
              authHeaders,
            },
          ),
        );
      } finally {
        await cleanupLogArchive(archive.path);
      }
    },
    getDeviceSnapshot: async () => buildDeviceSnapshot(),
    prepareCompactLogArchive: async (archiveOptions) => {
      const progressId = archiveOptions?.progressId;
      const progressEmitter = progressId ? getUploadProgressEmitter(progressId) : null;
      return prepareCompactLogArchive({
        full: archiveOptions?.full,
        createFullArchive: options.createFullLogArchive,
        onProgress: progressEmitter
          ? (event) => {
              progressEmitter.fire({
                id: progressId!,
                phase: "preparing",
                uploadedBytes: event.processedBytes,
                totalBytes: event.totalBytes,
              });
            }
          : undefined,
      });
    },
    cleanupPreparedLogArchive: (path) => cleanupLogArchive(path),
    revealLogArchive: async (path) => {
      if (options.revealPath) {
        await options.revealPath(path);
        return;
      }
    },
  };
}
