import { describe, expect, it } from "vitest";

import { workspaceMcpTrustModule } from "./module.js";

// The contract test imports only contract and module, never knowing who the implementation is; the same test should run against both the real implementation and the cross-process proxy.
describe("workspace-mcp-trust contract", () => {
  it("declares its module manifest", () => {
    expect(workspaceMcpTrustModule.id).toBe("workspace-mcp-trust");
  });
});
