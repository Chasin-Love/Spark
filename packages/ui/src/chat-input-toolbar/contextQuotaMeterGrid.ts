export function getContextQuotaMeterGridClass(count: number): string {
  // Start/Coding quotas come from a server snapshot and may actually be 1/2/3 bars; the official MCP
  // row has moved to a spanning row below the grid, so even a mistakenly larger count must not squeeze the 320px overlay into four columns.
  // Three fixed columns would leave holes with two quotas and pointlessly narrow a single quota.
  if (count <= 1) {
    return "grid-cols-1";
  }
  if (count === 2) {
    return "grid-cols-2";
  }
  if (count === 3) {
    return "grid-cols-3";
  }
  return "grid-cols-3";
}
