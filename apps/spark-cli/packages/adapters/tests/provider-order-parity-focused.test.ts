import { describe, expect, it } from "vitest";
import { resolveOwnedOrder } from "../../../../../packages/provider/src/owned-order.ts";

// Parity criterion (user steering, 27 Nov 10:06 IST): first-class (vendor builtin),
// bring-your-own-key and local providers must be treated equally. A member the user
// never ordered must not jump ahead of the user's explicit order just because it
// shipped as a builtin.

describe("provider display order parity", () => {
  it("keeps the user's explicit order ahead of never-ordered builtin members", () => {
    // User explicitly moved their BYOK provider first. Unordered builtins must not
    // demote that explicit choice.
    const order = resolveOwnedOrder(
      ["zai", "bigmodel"],
      ["my-byok"],
      ["my-byok"],
    );
    expect([...order]).toEqual(["my-byok", "zai", "bigmodel"]);
  });

  it("treats never-ordered personal members ahead of builtin ones, so no vendor builtin ever outranks a provider he configured", () => {
    // Neutrality ledger #2 (user steering, 27 Nov 23:38 IST) superseded the 10:07
    // builtin-first subgroup rule in this file: unordered personal members lead the
    // trailing group, builtin members follow.
    const order = resolveOwnedOrder(
      ["zai", "bigmodel"],
      ["my-byok", "my-local"],
      [],
    );
    expect([...order]).toEqual(["my-byok", "my-local", "zai", "bigmodel"]);
  });

  it("a remote-added builtin lands after explicit user choices but before unordered personal members", () => {
    const order = resolveOwnedOrder(
      ["zai", "bigmodel", "new-remote-builtin"],
      ["my-byok"],
      ["my-byok", "zai"],
    );
    expect([...order]).toEqual(["my-byok", "zai", "bigmodel", "new-remote-builtin"]);
  });

  it("ignores requested ids that are not members, in both groups", () => {
    const order = resolveOwnedOrder(["zai"], ["my-byok"], ["ghost", "my-byok", "zai"]);
    expect([...order]).toEqual(["my-byok", "zai"]);
  });
});
