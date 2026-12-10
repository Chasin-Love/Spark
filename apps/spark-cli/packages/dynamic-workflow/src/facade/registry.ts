import ts from "typescript";
import { FACADE_FILE_NAME } from "./dts.js";

/**
 * The world-read registry:
 * the single source of truth of **(facade container, member) -> op**. One table, three consumers - the site collection of `analysis/sites.ts`,
 * the facade-siting diagnostic of `analysis/facade-misuse.ts`, the rewriting of `lowering/lower.ts` - so adding one
 * world-read primitive is **adding one row**, with the consumers untouched.
 *
 * ————————————————————————————————————————————————————————————————
 * Why the key must carry the **declaring container**, not just the member name:
 * ————————————————————————————————————————————————————————————————
 * `git.log` collides with the top-level `log()`. A bare-name set has only two outcomes: minting a
 * world-read site for every progress message, or losing the `git.log` site entirely - and a facade call without a site has no journal
 * key, exactly the unreliability the facade-siting rule exists to prevent. Facade identity has long been
 * **judged by declaration** elsewhere (the misuse pass resolves the callee symbol, not its spelling), so this is only applying the same
 * rule consistently, not adding a rule.
 *
 * The op union type is **derived** from the table (see {@link WorldReadOp}): adding a row expands the Boundary A op vocabulary,
 * with no separate type declaration to change - the usual starting point of a second source of truth.
 */

/** One registry row: a member on a facade container, mapped to a Boundary A op. */
interface WorldReadRow {
  /** The name of the facade container declaring the member (the `files` of `declare const files: {...}`). */
  readonly container: string;
  /** The member name on the container (the `glob` of `files.glob`). */
  readonly member: string;
  /** The Boundary A op name. **Need not** equal the member name: `git.log` -> `"git-log"`. */
  readonly op: string;
}

/**
 * The world-read registry. Adding a primitive = adding a row.
 *
 * The `git.log` row is the reason this table exists: its member name collides with the top-level `log()`, and the key here carries the container,
 * so the two never meet (see the top of this module).
 */
export const WORLD_READ_REGISTRY = [
  { container: "files", member: "glob", op: "glob" },
  { container: "files", member: "read", op: "read" },
  { container: "files", member: "grep", op: "grep" },
  { container: "git", member: "changedFiles", op: "git-changed-files" },
  { container: "git", member: "diff", op: "git-diff" },
  { container: "git", member: "status", op: "git-status" },
  { container: "git", member: "log", op: "git-log" },
  // world.run: journaled command execution. The same table, the same
  // mechanism - the difference between "read" and "effect" lives in the authorization surface (a compile-time literal cmd + a confirmation window) and the journal
  // node kind (world-run), not in site identity.
  { container: "world", member: "run", op: "run" },
] as const satisfies readonly WorldReadRow[];

/**
 * The world-read operations (read-only, journalable). Derived from the registry, so adding a row expands the op vocabulary.
 * Used by both Boundary A `worldRead(siteId, op, args)` and the journal `inputHash({op, args})`.
 */
export type WorldReadOp = (typeof WORLD_READ_REGISTRY)[number]["op"];

/**
 * The artifact registry: the six members of the container `artifact`
 * -> the six Boundary A ops. **Same shape as the world-read registry, but a separate table**, deliberately:
 *
 * every row of the world-read table ultimately lands on `driver.executeWorldRead`, with the semantics of a "read"; of the two artifact families,
 * one is an effect writing into the store (`publishArtifact`), the other never passes the driver (`declareArtifact`). Mixing them
 * into one table would saddle the world-read branches in misuse / lowering / the engine with an "unless it is actually an
 * artifact" fork - and those three places are exactly where adding a primitive should be a zero-line change.
 *
 * Note on terminology: the artifacts here are **user-facing products**, not the engine-internal top-level return value.
 */
export interface ArtifactRow {
  /** The name of the facade container declaring the member (always `artifact`). */
  readonly container: "artifact";
  /** The member name on the container. */
  readonly member: string;
  /** The Boundary A op name (equal to the member name - artifact members have no collision history like `git.log`). */
  readonly op: string;
  /**
   * The member family. `content` is an effect (async, via driver, rejectable), `preset` a declaration (synchronous void,
   * not via driver). The family decides whether lowering rewrites into `publishArtifact` or `declareArtifact`,
   * and whether overflow is a node rejection or a failRun, so it must live in the same row as the op, not be judged separately in three places.
   */
  readonly family: "content" | "preset";
}

/** The artifact registry. Adding an artifact kind = adding a row. */
export const ARTIFACT_REGISTRY = [
  { container: "artifact", member: "file", op: "file", family: "content" },
  { container: "artifact", member: "markdown", op: "markdown", family: "content" },
  { container: "artifact", member: "chart", op: "chart", family: "preset" },
  { container: "artifact", member: "table", op: "table", family: "preset" },
  { container: "artifact", member: "metrics", op: "metrics", family: "preset" },
  { container: "artifact", member: "board", op: "board", family: "preset" },
] as const satisfies readonly ArtifactRow[];

/** All artifact ops (the six members). Derived from the registry, so adding a row expands the vocabulary. */
export type ArtifactOp = (typeof ARTIFACT_REGISTRY)[number]["op"];

/** The ops of content members (effects: async, via driver, returning `ArtifactRef`). */
export type ArtifactContentOp = Extract<
  (typeof ARTIFACT_REGISTRY)[number],
  { family: "content" }
>["op"];

/** The ops of preset members (declarations: synchronous void, not via driver). */
export type ArtifactPresetOp = Extract<
  (typeof ARTIFACT_REGISTRY)[number],
  { family: "preset" }
>["op"];

/**
 * Registry lookup: (container, member) -> artifact row. A non-artifact member returns undefined.
 *
 * Returns **the literal types of the table elements** (rather than the widened {@link ArtifactRow}): the `op` and `family` union
 * types are entirely derived from this table, and widening once would push them back to `string`, leaving the site table and lowering
 * without a dispatch basis.
 */
function artifactRow(
  container: string | undefined,
  member: string,
): (typeof ARTIFACT_REGISTRY)[number] | undefined {
  if (container === undefined) return undefined;
  return ARTIFACT_REGISTRY.find((row) => row.container === container && row.member === member);
}

/** The artifact row a facade symbol resolves to (judged by declaring container); undefined for a non-artifact member. */
export function artifactRowOfSymbol(
  symbol: ts.Symbol | undefined,
): (typeof ARTIFACT_REGISTRY)[number] | undefined {
  const member = facadeMemberOf(symbol);
  if (member === undefined) return undefined;
  return artifactRow(member.container, member.member);
}

/** Which family an artifact op belongs to. Ops derive from the registry, so this necessarily hits. */
export function artifactFamilyOf(op: ArtifactOp): "content" | "preset" {
  const row = ARTIFACT_REGISTRY.find((candidate) => candidate.op === op);
  if (row === undefined) throw new Error(`unknown artifact op: ${op}`);
  return row.family;
}

/** Whether the op is a preset member (the declaration family). Both the engine and the analyzer dispatch two entirely different paths on it. */
export function isArtifactPresetOp(op: string): op is ArtifactPresetOp {
  return ARTIFACT_REGISTRY.some((row) => row.op === op && row.family === "preset");
}

/**
 * The container `ask` lives in: not a world-read, but likewise a **site-producing** facade member, so the facade-siting
 * rule constrains it the same (direct calls only). Placed here so "which members produce sites" has exactly one list.
 */
const ASK_MEMBER = { container: "Agent", member: "ask" } as const;

/**
 * The site-producing top-level facade functions (no container). `log` produces no site and is absent. `hole` is here: a hole
 * has a site id (the name key `hole#<hash>`) and a host call (docs/dynamic-workflow/authoring.md "Holes"), its identity likewise judged by the **declaration file** - a script own `hole` function is someone else function.
 * The site-producing top-level facade functions, judged by the **declaration file** - a script own same-named function is someone else's.
 */
const SITE_PRODUCING_FUNCTIONS = ["agent", "report", "hole"] as const;

/**
 * The names of site-producing top-level facade functions. The bare-callee branch of `sites.ts` dispatches on it, so "which top-level function
 * produces a site" has exactly this one list.
 *
 * `report` is here and `log` is not; the difference is not severity but **having a journal key**:
 * report has one `dwf_node` row (deduping replay by site x ordinal), so the facade-siting rule
 * (direct calls only) must constrain it - a report call without a site is a journal record without a key.
 * `log` has no site, so there is nothing aliasing could break.
 */
type SiteProducingFunction = (typeof SITE_PRODUCING_FUNCTIONS)[number];

/**
 * The site-producing **top-level function** a facade symbol resolves to (judged by declaration: the container must be absent).
 * Non-facade symbols, facade container members, and site-less top-level functions like `log` all return undefined.
 */
export function siteProducingFunctionOfSymbol(
  symbol: ts.Symbol | undefined,
): SiteProducingFunction | undefined {
  const member = facadeMemberOf(symbol);
  if (member === undefined || member.container !== undefined) return undefined;
  return SITE_PRODUCING_FUNCTIONS.find((name) => name === member.member);
}

/**
 * The **display markers** among the top-level facade functions: they have facade identity but produce no site. Only `phase` for now.
 *
 * Why it is not in {@link SITE_PRODUCING_FUNCTIONS} but its own list: that list answers
 * "which top-level function produces a site", while `phase` has no site id, no journal row, no host call -
 * lowering erases it straight into `void 0`. Mixing it into the site-producing list would make facade-misuse pass 2 ("a site-producing direct call that was not sited")
 * reject every legal `phase("gate")`.
 *
 * It is still a facade function declaration, so an alias escape (`const p = phase`) is still rejected by facade-misuse
 * pass 1 - lowering can therefore safely erase by node identity.
 */
const MARKER_FUNCTIONS = ["phase"] as const;

/** The names of the top-level display-marker facade functions. Derived from {@link MARKER_FUNCTIONS}; adding a marker is adding a row. */
type MarkerFunction = (typeof MARKER_FUNCTIONS)[number];

/**
 * The **display marker** top-level function a facade symbol resolves to (judged by declaration: the container must be absent),
 * undefined for a non-marker. Same shape as {@link siteProducingFunctionOfSymbol}, deliberately a separate table.
 */
export function markerFunctionOfSymbol(
  symbol: ts.Symbol | undefined,
): MarkerFunction | undefined {
  const member = facadeMemberOf(symbol);
  if (member === undefined || member.container !== undefined) return undefined;
  return MARKER_FUNCTIONS.find((name) => name === member.member);
}

/**
 * The **pure-value constructors** among the top-level facade functions: facade identity, but no site produced and no host crossed. Currently only
 * `model`（docs/dynamic-workflow/authoring.md「Choosing a model per subagent」）。
 *
 * `ModelRef`, living entirely in the type system: at runtime it is the model-name string itself, so lowering erases `model("x")`
 * into the argument `"x"`, and the sandbox has neither `__host.model` nor a journal row. Same reason as
 * {@link MARKER_FUNCTIONS} for a separate list: it produces no site, and mixing it into the site-producing list would make facade-misuse pass 2 reject
 * every legal call; it is still a facade function declaration, so an alias escape (`const m = model`) is still rejected by pass 1,
 * and lowering can therefore safely erase by node identity.
 */
const VALUE_FUNCTIONS = ["model"] as const;

/** The names of the top-level pure-value facade functions. Derived from {@link VALUE_FUNCTIONS}. */
type ValueFunction = (typeof VALUE_FUNCTIONS)[number];

/** The pure-value top-level function a facade symbol resolves to (judged by declaration: the container must be absent), otherwise undefined. */
export function valueFunctionOfSymbol(symbol: ts.Symbol | undefined): ValueFunction | undefined {
  const member = facadeMemberOf(symbol);
  if (member === undefined || member.container !== undefined) return undefined;
  return VALUE_FUNCTIONS.find((name) => name === member.member);
}

/**
 * All site-producing facade member names (world-read members + `ask`). A **bare-name** list, usable only in a
 * two-stage judgment of "candidates by name first, identity by declaration second" - never as identity evidence alone (see the top of this module).
 *
 * With `git.log` landed, this set **contains `"log"`**, while the top-level `log()` produces no site. Not a contradiction,
 * but proof of why this list can only be a candidate key: identity must come from (container, member) or declaration resolution;
 * the name alone cannot answer. The one property still relied on is **no two facade containers declare a same-named member** -
 * the set carries no container, and a duplicate would make the name reverse-looked-up from it ambiguous (the facade-misuse diagnostic copy cites it).
 */
export const SITE_MEMBER_NAMES: ReadonlySet<string> = new Set<string>([
  ASK_MEMBER.member,
  ...WORLD_READ_REGISTRY.map((row) => row.member),
  ...ARTIFACT_REGISTRY.map((row) => row.member),
]);

/**
 * Registry lookup: (container, member) -> op. A container of undefined (a top-level function) never hits - world-reads
 * always hang on a facade container object.
 */
export function worldReadOp(
  container: string | undefined,
  member: string,
): WorldReadOp | undefined {
  if (container === undefined) return undefined;
  return WORLD_READ_REGISTRY.find((row) => row.container === container && row.member === member)
    ?.op;
}

/**
 * Whether (container, member) is a site-producing facade call (world-read, artifact, `Agent.ask`, or a top-level
 * `agent`/`report`）。
 *
 * artifact member here, for the same reason as `report`: they have journal keys (`artifact#N` x ordinal),
 * and a publish without a site is a journal row without a key - exactly what the facade-siting rule guards against.
 */
export function isSiteProducing(container: string | undefined, member: string): boolean {
  if (container === undefined) return SITE_PRODUCING_FUNCTIONS.some((name) => name === member);
  if (container === ASK_MEMBER.container && member === ASK_MEMBER.member) return true;
  if (artifactRow(container, member) !== undefined) return true;
  return worldReadOp(container, member) !== undefined;
}

/**
 * The **container name** a facade declaration belongs to: the `glob` of `declare const files: { glob(...) }` -> `"files"`,
 * the `ask` of `declare interface Agent { ask(...) }` -> `"Agent"`, a top-level `declare function agent()` ->
 * undefined (no container).
 *
 * Implementation: a member declaration is a method/property signature inside a type literal/interface body; walk up from it to the
 * VariableDeclaration (a const container) or InterfaceDeclaration / TypeAliasDeclaration (a named-type container)
 * and take its name. Only declarations landing in the facade `.d.ts` count - a script custom same-named member is always undefined.
 */
export function facadeContainerOf(declaration: ts.Node | undefined): string | undefined {
  if (declaration === undefined) return undefined;
  if (declaration.getSourceFile().fileName !== FACADE_FILE_NAME) return undefined;
  for (let node: ts.Node | undefined = declaration.parent; node !== undefined; node = node.parent) {
    if (ts.isVariableDeclaration(node)) {
      return ts.isIdentifier(node.name) ? node.name.text : undefined;
    }
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return node.name.text;
    if (ts.isSourceFile(node)) return undefined;
  }
  return undefined;
}

/**
 * The (container, member) identity of a facade symbol. Any declaration of the symbol landing inside the facade `.d.ts` is a hit;
 * the container resolves upward from that declaration (a top-level facade function has no container). A non-facade symbol -> undefined.
 */
export function facadeMemberOf(
  symbol: ts.Symbol | undefined,
): { container: string | undefined; member: string } | undefined {
  const declaration = symbol?.declarations?.find(
    (decl) => decl.getSourceFile().fileName === FACADE_FILE_NAME,
  );
  if (declaration === undefined || symbol === undefined) return undefined;
  return { container: facadeContainerOf(declaration), member: symbol.name };
}

/** The world-read op a facade symbol resolves to (judged by declaring container); undefined for a non-world-read. */
export function worldReadOpOfSymbol(symbol: ts.Symbol | undefined): WorldReadOp | undefined {
  const member = facadeMemberOf(symbol);
  if (member === undefined) return undefined;
  return worldReadOp(member.container, member.member);
}
