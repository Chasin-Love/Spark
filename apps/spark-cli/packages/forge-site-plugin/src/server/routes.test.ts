import { describe, expect, it } from "vitest";
import { resourcePath } from "./routes.ts";

const SITE = "1978123456789012480";
const DEP = "1978123456789012481";

describe("resourcePath", () => {
  it.each([
    ["forge-site://usage", "/api/v1/sites/usage"],
    ["forge-site://plans", "/api/v1/sites/plans"],
    ["forge-site://sites", "/api/v1/sites"],
    ["forge-site://sites?cursor=", "/api/v1/sites"],
    [
      "forge-site://sites?cursor=a%2Fb&limit=20",
      "/api/v1/sites?cursor=a%2Fb&limit=20",
    ],
    [`forge-site://sites/${SITE}`, `/api/v1/sites/${SITE}`],
    [
      `forge-site://sites/${SITE}/deployments?cursor=x`,
      `/api/v1/sites/${SITE}/deployments?cursor=x`,
    ],
    [
      `forge-site://sites/${SITE}/deployments/${DEP}`,
      `/api/v1/sites/${SITE}/deployments/${DEP}`,
    ],
    [`forge-site://sites/${SITE}/cover`, `/api/v1/sites/${SITE}/cover`],
    [`forge-site://sites/${SITE}/analytics`, `/api/v1/sites/${SITE}/analytics`],
    [
      `forge-site://sites/${SITE}/analytics?range=30d`,
      `/api/v1/sites/${SITE}/analytics?range=30d`,
    ],
    [
      `forge-site://sites/analytics/pv24h?siteIds=${SITE},${DEP}`,
      `/api/v1/sites/analytics/pv24h?siteIds=${SITE}%2C${DEP}`,
    ],
    [
      `forge-site://sites/${SITE}/deployments/${DEP}/logs?offset=12`,
      `/api/v1/sites/${SITE}/deployments/${DEP}/logs?offset=12`,
    ],
  ])("maps %s", (uri, path) => {
    expect(resourcePath(uri)).toBe(path);
  });

  it.each([
    "forge-site://other",
    "https://sites/1",
    "forge-site://usage?cursor=1",
    "forge-site://plans?limit=1",
    "forge-site://plans/free",
    "forge-site://sites/abc",
    "forge-site://sites/0123",
    "forge-site://sites/1/deployments/2/logs/extra",
    "forge-site://sites/1/cover/2",
    "forge-site://sites/1/cover?offset=1",
    "forge-site://sites/1/settings",
    "forge-site://sites/1/deployments/2/logs?offset=-1",
    "forge-site://sites?limit=1e3",
    "forge-site://sites?cursor=a&cursor=b",
    "forge-site://sites/1/deployments/2?offset=1",
    "forge-site://user@sites",
    "forge-site://sites/..%2Fusage",
    "forge-site://sites/1/analytics?range=1y",
    "forge-site://sites/1/analytics?offset=1",
    "forge-site://sites/1/analytics/pages",
    "forge-site://sites/analytics",
    "forge-site://sites/analytics/pv24h?siteIds=1,abc",
    `forge-site://sites/analytics/pv24h?siteIds=${Array(21).fill("1").join(",")}`,
    "forge-site://sites/analytics/pv24h?range=24h",
    "not a uri",
  ])("rejects %s", (uri) => {
    expect(resourcePath(uri)).toBeUndefined();
  });
});
