export interface ApiRequestInit extends RequestInit {
  timeoutMs?: number;
  /** Non-login-validation requests such as backfilling associations handle 401 themselves, and must not trigger a global sign-out. */
  authFailurePolicy?: "caller-handled";
}

export interface ApiClient {
  request(input: string | URL, init?: ApiRequestInit): Promise<Response>;
}

/** Validates only the request header characters, not the Token identity; an empty value or illegal characters generate no Authorization. */
export function toBearerAuthorization(token: string | null | undefined): string | null {
  const value = token?.trim();
  return value && /^[\x21-\x7e]+$/.test(value) ? `Bearer ${value}` : null;
}

export type SparkJwtTokenResolver = () =>
  | string
  | null
  | undefined
  | Promise<string | null | undefined>;

/** The configuration allows anonymous reads; when the credential is unreadable or malformed it must not block the configuration, and the raw exception is not exposed. */
export async function resolveOptionalSparkAuthorization(
  resolveToken?: SparkJwtTokenResolver,
): Promise<string | null> {
  try {
    return toBearerAuthorization(await resolveToken?.());
  } catch {
    return null;
  }
}

export interface ApiErrorOptions {
  message: string;
  url: string;
  method?: string;
  status?: number;
  responseHeaders?: Record<string, string>;
  cause?: unknown;
}

export class ApiError extends Error {
  readonly url: string;
  readonly method: string;
  readonly status?: number;
  readonly responseHeaders?: Record<string, string>;

  constructor(options: ApiErrorOptions) {
    super(options.message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "ApiError";
    this.url = options.url;
    this.method = (options.method ?? "GET").toUpperCase();
    this.status = options.status;
    this.responseHeaders = options.responseHeaders;
  }
}
