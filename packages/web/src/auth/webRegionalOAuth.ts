import { ZAI_CN_PROVIDER_ID, ZAI_PROVIDER_ID, type UserInfo } from "@spark/shared";
import { toUserInfo } from "#src/auth/zaiWebOAuthProvider.js";

export type RegionalOAuthProvider = typeof ZAI_CN_PROVIDER_ID | typeof ZAI_PROVIDER_ID;
interface RegionalFlow {
  flowId: string;
  authorizeUrl: string;
  /** server-side authorization state; the authorization site returns it verbatim to the Web callback page, used to recover the pending. */
  state: string;
  /** remaining lifetime in milliseconds from the init response, computed from the server's server_time, independent of the local clock. */
  lifetimeMs: number;
  intervalMs: number;
  provider: RegionalOAuthProvider;
}

async function fetchWithDeadline<T>(
  path: string,
  init: RequestInit,
  signal: AbortSignal,
  read: (response: Response) => Promise<T>,
): Promise<T> {
  if (signal.aborted) throw signal.reason ?? new DOMException("Request aborted", "AbortError");

  // Bug cause: AbortSignal.any exists only from Chrome 116; Chrome/Edge 111-115 threw TypeError before the init request,
  // and the remote-control login popup closed right after. Merge caller cancellation and the 15-second deadline with a basic AbortController; the deadline covers body reading.
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(
    () => controller.abort(new DOMException("Request timed out", "TimeoutError")),
    15_000,
  );
  try {
    const response = await fetch(path, { ...init, signal: controller.signal });
    if (!response.ok) throw new Error("OAuth request failed");
    return await read(response);
  } catch (error) {
    // on a status-code failure the body is unread; release the connection before lifting the deadline.
    controller.abort();
    throw error;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
  }
}

function requestData(
  path: string,
  pollToken: string,
  signal: AbortSignal,
  provider?: RegionalOAuthProvider,
): Promise<Record<string, unknown>> {
  return fetchWithDeadline(
    path,
    {
      method: provider ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${pollToken}`,
        ...(provider ? { "Content-Type": "application/json" } : {}),
      },
      ...(provider ? { body: JSON.stringify({ provider }) } : {}),
    },
    signal,
    async (response) => {
      const payload = await response.json();
      if (payload?.code !== 0 || !payload.data || typeof payload.data !== "object")
        throw new Error("Invalid OAuth response");
      return payload.data;
    },
  );
}

/**
 * hands the code/state the authorization site returned to the Web callback page over to the backend, which exchanges it and completes the flow.
 *
 * same as the official site's relay page /app/oauth/login: same-origin GET, the frontend never exchanges the authorization code. The response is an HTML result page;
 * its copy is not parsed - success or failure is judged by the following poll's ready / failed.
 */
export async function forwardRegionalOAuthCallback(
  provider: RegionalOAuthProvider,
  code: string,
  state: string,
  signal: AbortSignal,
): Promise<void> {
  await fetchWithDeadline(
    `/api/v1/oauth/cli/callback/${provider}?${new URLSearchParams({ code, state }).toString()}`,
    { method: "GET", cache: "no-store", credentials: "same-origin" },
    signal,
    (response) => response.text(),
  );
}

export async function initializeRegionalOAuth(
  provider: RegionalOAuthProvider,
  token: string,
  signal: AbortSignal,
): Promise<RegionalFlow> {
  const data = await requestData("/api/v1/oauth/cli/init", token, signal, provider);
  if (
    typeof data.authorize_url !== "string" ||
    typeof data.flow_id !== "string" ||
    !data.flow_id.trim() ||
    typeof data.expires_at !== "number" ||
    typeof data.poll_interval_sec !== "number"
  )
    throw new Error("Invalid OAuth flow");
  const url = new URL(data.authorize_url);
  const state = url.searchParams.get("state")?.trim() ?? "";
  // Bug cause: the old logic subtracted the server's expires_at from the browser's Date.now(); when the phone or computer clock ran about 5+ minutes fast,
  // the 300-second flow's remaining lifetime went negative and every attempt reported Invalid OAuth flow. expires_at and the same response's server_time
  // share the server clock, and subtracting them gives a clock-independent remaining lifetime; when the server returns no numeric server_time, fall back to local time.
  const serverNowMs = typeof data.server_time === "number" ? data.server_time * 1000 : Date.now();
  const lifetimeMs = Math.min(data.expires_at * 1000 - serverNowMs, 10 * 60_000);
  const intervalMs = data.poll_interval_sec * 1000;
  if (
    url.protocol !== "https:" ||
    !state ||
    !Number.isFinite(lifetimeMs) ||
    !Number.isFinite(intervalMs) ||
    intervalMs < 1000 ||
    intervalMs >= lifetimeMs
  )
    throw new Error("Invalid OAuth flow");
  return {
    flowId: data.flow_id,
    authorizeUrl: data.authorize_url,
    state,
    lifetimeMs,
    intervalMs,
    provider,
  };
}

export async function pollRegionalOAuth(
  flow: Pick<RegionalFlow, "flowId" | "provider">,
  token: string,
  signal: AbortSignal,
): Promise<{ forgeJwtToken: string; userInfo: UserInfo; businessAccessToken?: string } | null> {
  const data = await requestData(
    `/api/v1/oauth/cli/poll/${encodeURIComponent(flow.flowId)}`,
    token,
    signal,
  );
  if (data.status === "pending") return null;
  const user = data.user as Record<string, unknown> | null;
  // only the backend-canonical user_id may be the principal; upstream id/sub and cache-shaped ids are no substitute.
  const userId = typeof user?.user_id === "string" ? user.user_id.trim() : "";
  const userInfo = userId
    ? toUserInfo({ user_id: userId, name: user?.name, email: user?.email, avatar: user?.avatar })
    : null;
  if (
    data.status !== "ready" ||
    typeof data.token !== "string" ||
    !data.token.trim() ||
    !userInfo ||
    userInfo.id === "unknown"
  )
    throw new Error("OAuth authorization did not complete");
  const upstream = data.zai as Record<string, unknown> | undefined;
  const businessAccessToken =
    flow.provider === ZAI_PROVIDER_ID && typeof upstream?.access_token === "string"
      ? upstream.access_token.trim()
      : "";
  return {
    forgeJwtToken: data.token.trim(),
    userInfo,
    ...(businessAccessToken ? { businessAccessToken } : {}),
  };
}

export function waitForRegionalPoll(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, milliseconds);
    signal.addEventListener("abort", abort, { once: true });
  });
}
