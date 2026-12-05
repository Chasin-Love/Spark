import { type ApiClient } from "@spark/shared";
import { readApiJson } from "../providers/api/apiJson.js";
import type { RemoteEnvelope } from "./accountProviderApiTypes.js";

function isSuccessfulRemoteCode(code: unknown): boolean {
  if (code === null || code === undefined) {
    return true;
  }
  if (typeof code === "number") {
    return code === 0 || code === 200;
  }
  if (typeof code === "string") {
    return code === "0" || code === "200";
  }
  return false;
}

export class AccountProviderApiClient {
  constructor(readonly apiClient: ApiClient) {}

  async fetchRemoteData<T>(url: string, init: RequestInit): Promise<T | null> {
    const payload = await readApiJson<RemoteEnvelope<T>>(this.apiClient, url, init);
    // Some BigModel business APIs return code=200 on success, not code=0.
    if (!isSuccessfulRemoteCode(payload.code)) {
      return null;
    }

    return payload.data ?? null;
  }
}
