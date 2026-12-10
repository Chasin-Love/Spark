import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { INSECURE_ENDPOINT_WARNING, insecureEndpointWarning } from "../src/lib/insecureEndpointWarning";

describe("clear-text key warning (warn, never block)", () => {
  it("warns for http to another computer", () => {
    expect(insecureEndpointWarning("http://example.com/v1")).toBe(INSECURE_ENDPOINT_WARNING);
    expect(insecureEndpointWarning("http://192.168.1.5:8080/v1")).toBe(INSECURE_ENDPOINT_WARNING);
  });
  it("stays quiet for this machine, https, empty and junk", () => {
    for (const v of ["http://127.0.0.1:11434/v1", "http://localhost:8080", "http://[::1]:9/v1", "https://api.example.com", "", "   ", "not a url", "ftp://x"]) {
      expect(insecureEndpointWarning(v)).toBeNull();
    }
    expect(insecureEndpointWarning(undefined)).toBeNull();
  });
  it("the warning never blocks and says so; it is shown on both screens", () => {
    expect(INSECURE_ENDPOINT_WARNING).toContain("You can still save it");
    for (const f of ["src/settings/model-provider-section/ProviderCardSections.tsx", "src/login/LoginApiKeyForm.tsx"]) {
      expect(readFileSync(resolve(__dirname, "..", f), "utf8")).toContain("insecureEndpointWarning(");
    }
  });
});

describe("first-run model add is never silent (source check, weak)", () => {
  it("retries, shows the reason, and reuses the saved provider", () => {
    const src = readFileSync(resolve(__dirname, "..", "src/login/LoginApiKeyForm.tsx"), "utf8");
    expect(src).toContain("attempt < 5");
    expect(src).toContain("could not be added");
    expect(src).toContain("savedProviderId");
  });
});

import { INSECURE_MCP_WARNING } from "../src/lib/insecureEndpointWarning";
describe("tool server (MCP) address warning", () => {
  it("warns for http to another computer, quiet for local and https, never blocks", () => {
    expect(insecureEndpointWarning("http://tools.example.com/mcp", "mcp")).toBe(INSECURE_MCP_WARNING);
    expect(insecureEndpointWarning("http://localhost:3000/mcp", "mcp")).toBeNull();
    expect(insecureEndpointWarning("https://tools.example.com/mcp", "mcp")).toBeNull();
    expect(INSECURE_MCP_WARNING).toContain("You can still save it");
    expect(readFileSync(resolve(__dirname, "../src/settings/McpServerForm.tsx"), "utf8")).toContain('insecureEndpointWarning(form.url, "mcp")');
  });
});
