import { describe, expect, it, vi } from "vitest";
import { DEFAULT_ZCODE_ENDPOINT_ORIGIN } from "@spark/shared";
import { createNodeApiClient } from "../src/providers/api/nodeApiClient.js";

describe("vendor gate in the node API client", () => {
  it("fails at once, without any network call, for a vendor address swapped to the inert origin", async () => {
    const fetchImpl = vi.fn();
    const client = createNodeApiClient({
      fetchImpl: fetchImpl as never,
      resolveSparkEndpointOrigin: async () => "http://127.0.0.1:9",
    });
    await expect(client.request(`${DEFAULT_ZCODE_ENDPOINT_ORIGIN}/api/v1/anything`)).rejects.toThrow(/vendor endpoints are off/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it("still calls other addresses normally", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));
    const client = createNodeApiClient({ fetchImpl: fetchImpl as never, resolveSparkEndpointOrigin: async () => "http://127.0.0.1:9" });
    await client.request("https://example.com/own-server");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
