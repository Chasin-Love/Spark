import {
  ApiError,
  ProjectAccessTokenClient,
  ProjectAccessTokenError,
  ProjectAccessTokenHttpStatusError,
  ProjectAccessTokenTransientError,
  projectAccessTokenRetryAfterMs,
  type ApiClient,
} from "@spark/shared";
import type { ICredentialService } from "#src/credential/credential.js";
import type { LocalCredentialService } from "#src/credential/credentialService.js";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { readApiJson } from "#src/providers/api/apiJson.js";

const PROJECT_TOKEN_REQUEST_TIMEOUT_MS = 15_000;
const log = createServiceLogger("project-access-token");

/** Local and old remote-attach entries reuse the same HTTP/ID storage constraints; each auth owner holds only one instance. */
export function createAccountProjectTokenClient(
  apiClient: ApiClient,
  credentialService: Pick<ICredentialService, "load" | "save" | "delete"> &
    Partial<Pick<LocalCredentialService, "recoverUnreadable">>,
): ProjectAccessTokenClient {
  return new ProjectAccessTokenClient({
    request: async (url, init) => {
      try {
        return await readApiJson(apiClient, url, {
          ...init,
          timeoutMs: PROJECT_TOKEN_REQUEST_TIMEOUT_MS,
        });
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return { code: 404 };
        // Acknowledge only transport exceptions/internal timeouts and transient HTTP statuses; JSON parse and unknown exceptions must not restore the old PAT.
        if (error instanceof ApiError) {
          const status = error.status;
          if (status === 429 || (status !== undefined && status >= 500 && status < 600))
            throw new ProjectAccessTokenTransientError({
              kind: "http",
              status,
              ...(status === 429
                ? {
                    retryAfterMs: projectAccessTokenRetryAfterMs(
                      error.responseHeaders?.["retry-after"],
                    ),
                  }
                : {}),
            });
          if (status === undefined && error.cause instanceof TypeError)
            throw new ProjectAccessTokenTransientError({ kind: "network" });
          if (
            status === undefined &&
            error.cause instanceof DOMException &&
            ["AbortError", "TimeoutError"].includes(error.cause.name)
          )
            throw new ProjectAccessTokenTransientError({ kind: "timeout" });
          // Bug cause (ZCT-2111046389485834240): non-transient statuses and 2xx non-JSON used to be thrown as-is,
          // and the token-exchange client could only record project_token_request_failed. Only the status code/fixed code is kept here, without the response body.
          if (status !== undefined && status >= 200 && status < 300)
            throw new ProjectAccessTokenError("project_token_invalid_response");
          if (status !== undefined) throw new ProjectAccessTokenHttpStatusError(status);
        }
        throw error;
      }
    },
    locationStore: credentialService,
    observe: (event) =>
      log.warn(
        undefined,
        event.code === "project_token_request_retry"
          ? "Project token issue failed temporarily, getting ready to retry"
          : event.code === "project_token_refresh_deferred"
            ? "Early project token refresh deferred"
            : event.code === "project_token_location_unreadable"
              ? "The project lookup cache cannot be decrypted, getting ready for a partial recovery"
              : event.code === "project_token_location_recovery"
                ? "Project lookup cache recheck finished"
                : "Failed to get the project token",
        event,
      ),
  });
}
