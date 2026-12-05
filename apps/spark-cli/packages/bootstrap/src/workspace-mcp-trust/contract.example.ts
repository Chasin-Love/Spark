import type { WorkspaceMcpTrustContract } from "./contract.js";

export async function exampleWorkspaceMcpTrust(authority: WorkspaceMcpTrustContract) {
  const items = await authority.inspect();
  const first = Object.entries(items)[0];
  if (!first) return;
  // A real call must come from the user explicit review action on the current row.
  await authority.decide(first[0], first[1].declarationDigest, true);
}
