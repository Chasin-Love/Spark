// ============================================================
// bundled-skills: builtin /workflow command + dynamic-workflows skill tripwire
// ============================================================
// The contract is at docs/dynamic-workflow/authoring.md "The `/workflow` command and the skill".
//
// What this assertion set guards is one thing: **the skill body stays in sync with the facade, and the facade appears exactly once**. Since 2026-09-21 the facade
// .d.ts is no longer re-sent with the CreateWorkflow description on every request (that was about 4.4k tokens); it is embedded verbatim in the marked block of SKILL.md
// section 16.2, with the skill gate on resolveInput guaranteeing the model has read it before writing a script. The body outside the marked block must not copy
// any signature again - a second copy inevitably drifts. So here we (1) pin the marked block byte-equal to FACADE_DTS, and (2) derive from
// FACADE_DTS the member set the body may use - change the facade and this file goes red, instead of letting the body quietly rot.
//
// There is also a negative assertion: another common Workflow tool API (pipeline/parallel/
// budget.total…) is similar in shape to this facade but different in fact. Once its vocabulary leaks into the body, the model writes scripts that fail to compile, and the diagnostics
// point at "nonexistent identifier" rather than "you used the wrong API", extremely hard to self-check. `phase` is the only entry taken off this list:
// dwf gained its own `phase("name")` phase marker (docs/dynamic-workflow/presentation.md), so the blacklist
// became a false positive, replaced by the "marker shape" positive assertion.
//
// Since 2026-09-21 the command and the skill no longer ship with the forge-guide plugin: the command compiles into the CLI (builtin-workflow-command.ts),
// the skill goes into packages/bundled-skills (bundled-skills.ts). The accident shape of "uninstall/disable the plugin and the entry vanishes wholesale"
// is thereby closed; this file also pins the new addresses of both assets.

import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createNodeSkillAdapter } from "@spark/adapters/skills";
import type { SkillRoot } from "@spark/contracts";
import { analyzeWorkflowScript, compileWorkflowScript, FACADE_DTS } from "@spark/dynamic-workflow";
import { describe, expect, it } from "vitest";
import {
  BUNDLED_SKILL_PACK_REQUIRED_PATHS,
  DYNAMIC_WORKFLOW_SKILL_NAME,
  resolveBundledSkillRoots,
} from "../src/app/bundled-skills.js";
import { collectDynamicWorkflowDisabledSkillPaths } from "../src/app/dynamic-workflow-gate.js";
import {
  resolveSparkBuiltinPromptCommand,
  resolveSparkBuiltinPromptCommandInvocation,
} from "../src/builtin-prompt-command.js";
import {
  BUILTIN_WORKFLOW_COMMAND,
  BUILTIN_WORKFLOW_COMMAND_NAME,
  expandBuiltinWorkflowCommandPrompt,
} from "../src/builtin-workflow-command.js";

const PACKAGES_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const PACK_ROOT = join(PACKAGES_ROOT, "bundled-skills");
const SKILL_NAME = DYNAMIC_WORKFLOW_SKILL_NAME;
const SKILL_DIR = join(PACK_ROOT, "skills", SKILL_NAME);
/** forge-guide stays an ordinary plugin skill root: proves the gray gate does not implicate skills outside the skill package. */
const GUIDE_PLUGIN_SKILLS_ROOT = join(PACKAGES_ROOT, "forge-guide-plugin", "skills");

/** The skill body trio: SKILL.md resident, the other two Read by the model on demand. */
const SKILL_FILES = ["SKILL.md", "patterns.md", "examples.md"] as const;

/** adapters/src/skills/index.ts:20 -- over-long skills are dropped outright, not warned. */
const MAX_DESCRIPTION_LENGTH = 1024;
/** core/src/context/sections/skills.ts:10 -- each description in the session listing shows only this many chars. */
const LISTING_DESCRIPTION_CHARS = 250;
/**
 * core/src/tool/handlers/skill.ts WORKFLOW_SKILL_MAX_BYTES -- the ceiling exclusive to this skill (other skills get
 * 100 000). Beyond it the text is truncated, and what gets cut would be the section 16 contract.
 */
const SKILL_TOOL_MAX_BYTES = 200_000;
/** The marked block in SKILL.md section 16.2 embedding FACADE_DTS verbatim. */
const FACADE_BLOCK_START = "<!-- facade-dts:start -->";
const FACADE_BLOCK_END = "<!-- facade-dts:end -->";
const FACADE_BLOCK_PATTERN = /<!-- facade-dts:start -->[\s\S]*?<!-- facade-dts:end -->/g;

/** The negative assertions (declare / phase shape / foreign vocabulary) look at the body, not that ambient declaration block. */
function stripFacadeBlock(text: string): string {
  return text.replace(FACADE_BLOCK_PATTERN, "");
}

async function readSkillFile(name: string): Promise<string> {
  return readFile(join(SKILL_DIR, name), "utf8");
}

async function readAllContent(): Promise<{ name: string; text: string }[]> {
  const skills = await Promise.all(
    SKILL_FILES.map(async (name) => ({ name, text: stripFacadeBlock(await readSkillFile(name)) })),
  );
  return [...skills, { name: "builtin /workflow", text: BUILTIN_WORKFLOW_COMMAND.content }];
}

/** Extract the flat frontmatter wrapped in `---`; the parse rules align with adapters parseFlatYaml (top-level scalars only). */
function parseFlatFrontmatter(text: string): Record<string, string> {
  const lines = text.split(/\r?\n/);
  if (lines[0] !== "---") return {};
  const end = lines.indexOf("---", 1);
  if (end === -1) return {};
  const entries: Record<string, string> = {};
  for (const line of lines.slice(1, end)) {
    if (/^\s/.test(line)) continue;
    const separator = line.indexOf(":");
    if (separator === -1) continue;
    const key = line.slice(0, separator).trim();
    const raw = line.slice(separator + 1).trim();
    entries[key] = raw.replace(/^"(.*)"$/s, "$1").replace(/^'(.*)'$/s, "$1");
  }
  return entries;
}

describe("builtin /workflow command", () => {
  it("declares the skill it depends on and passes the user's request through", () => {
    // skills: makes contracts formatCommandSkillInstructions generate a "call the Skill tool first" pre-instruction.
    // A misspelled name does not error, it only silently loses skill loading - so pinning it equals pinning the skill directory name.
    expect(BUILTIN_WORKFLOW_COMMAND.metadata.name).toBe(BUILTIN_WORKFLOW_COMMAND_NAME);
    expect(BUILTIN_WORKFLOW_COMMAND.metadata.skills).toEqual([SKILL_NAME]);
    expect(BUILTIN_WORKFLOW_COMMAND.metadata.description).toBeTruthy();
    expect(BUILTIN_WORKFLOW_COMMAND.metadata.argumentHint).toBeTruthy();

    // Without $ARGUMENTS, expandCustomCommandTemplate appends the arguments as a "User arguments:" tail block,
    // position uncontrolled; the command body must decide for itself where the user request lands.
    expect(BUILTIN_WORKFLOW_COMMAND.content).toContain("$ARGUMENTS");

    const prompt = expandBuiltinWorkflowCommandPrompt("ship the release");
    expect(prompt).toContain(`Required skills: \`${SKILL_NAME}\`.`);
    expect(prompt).toContain(`call the Skill tool for \`${SKILL_NAME}\``);
    expect(prompt).toContain("ship the release");
    expect(prompt).toContain("`CreateWorkflow`");
    expect(prompt).not.toContain("$ARGUMENTS");
  });

  it("expands through the builtin prompt resolver, and not while the gray gate is off", () => {
    // DWG-03: the directory side removed it, but the user can still type the command name by hand; both paths must give the same conclusion.
    expect(resolveSparkBuiltinPromptCommand("/workflow ship it")).toContain("ship it");
    expect(
      resolveSparkBuiltinPromptCommand("/workflow ship it", { dynamicWorkflowEnabled: true }),
    ).toContain("ship it");
    expect(
      resolveSparkBuiltinPromptCommand("/workflow ship it", { dynamicWorkflowEnabled: false }),
    ).toBe(undefined);
    // Expands with no arguments too: the model asks the user for a task per the skill, instead of treating "/workflow" as plain text.
    expect(resolveSparkBuiltinPromptCommand("/workflow")).toContain("Required skills");
    expect(resolveSparkBuiltinPromptCommand("please /workflow now")).toBe(undefined);
  });

  // launch.md "On demand: activation": the assembly layer must know which command was expanded to hang activation on `/workflow`.
  it("invocation 形态带命令名", () => {
    expect(resolveSparkBuiltinPromptCommandInvocation("/workflow ship it")).toMatchObject({
      name: BUILTIN_WORKFLOW_COMMAND_NAME,
    });
    expect(resolveSparkBuiltinPromptCommandInvocation("/WORKFLOW ship it")?.name).toBe(
      BUILTIN_WORKFLOW_COMMAND_NAME,
    );
    expect(resolveSparkBuiltinPromptCommandInvocation("/init")?.name).toBe("init");
    expect(
      resolveSparkBuiltinPromptCommandInvocation("/workflow x", { dynamicWorkflowEnabled: false }),
    ).toBeUndefined();
    expect(resolveSparkBuiltinPromptCommandInvocation("/unknown")).toBeUndefined();
  });
});

describe("bundled dynamic-workflows skill", () => {
  it("loads: name matches the directory, description fits the loader's cap", async () => {
    const frontmatter = parseFlatFrontmatter(await readSkillFile("SKILL.md"));

    expect(frontmatter.name).toBe(SKILL_NAME);
    expect(frontmatter.description).toBeTruthy();
    expect(frontmatter.description.length).toBeLessThan(MAX_DESCRIPTION_LENGTH);

    // Auto-trigger sees only the first 250 chars, so the trigger word must come first - and it must be the proper name CreateWorkflow,
    // not a generic "multi-agent": the latter would drag the model toward workflow in situations where the Agent tool is the right answer.
    expect(frontmatter.description.slice(0, LISTING_DESCRIPTION_CHARS)).toContain("CreateWorkflow");
  });

  it("ships every file the pack contract pins, and the pack pins every file shipped", async () => {
    const contents = await Promise.all(SKILL_FILES.map((name) => readSkillFile(name)));
    for (const text of contents) expect(text.length).toBeGreaterThan(0);

    // Two-way alignment: every file in the skill directory is a required asset (bundled-skills.ts refuses the whole package when one is missing),
    // and the contract must not retain files that no longer exist (otherwise stage/SEA builds fail forever).
    const pinned = new Set(BUNDLED_SKILL_PACK_REQUIRED_PATHS);
    for (const name of SKILL_FILES) expect(pinned).toContain(`skills/${SKILL_NAME}/${name}`);
    expect(pinned.size).toBe(SKILL_FILES.length);
  });

  it("embeds the facade verbatim, once, and stays under the Skill tool's byte cap", async () => {
    const skill = await readSkillFile("SKILL.md");
    // docs/dynamic-workflow/authoring.md "The authoring surface": the marked block holds the same constant the compiler eats,
    // byte-equal - the contract the model reads cannot drift from what compiles.
    const block = `${FACADE_BLOCK_START}\n\`\`\`ts\n${FACADE_DTS.trim()}\n\`\`\`\n${FACADE_BLOCK_END}`;
    expect(skill.split(block)).toHaveLength(2);
    expect(skill.match(FACADE_BLOCK_PATTERN)).toHaveLength(1);
    // The skill is the body the Skill tool returns in one shot; beyond the ceiling it gets truncated from the tail, and section 16 sits right at the tail.
    expect(Buffer.byteLength(skill, "utf8")).toBeLessThan(SKILL_TOOL_MAX_BYTES);
  });

  it("carries the contract the tool descriptions used to carry", async () => {
    // After the description was shortened, these sentences live only here (core/tests/workflow-routing-hints.test.ts pins the description side).
    const skill = await readSkillFile("SKILL.md");
    expect(skill).toContain("## 16. Tool reference");
    expect(skill).toContain("refuses\nto run until this skill has been loaded");
    expect(skill).toContain("**Three sources; pass exactly one.**");
    expect(skill).toContain(
      "Running a saved workflow\n  is the one call that does not need this skill loaded",
    );
    expect(skill).toContain("`max_concurrency`");
    expect(skill).toContain("`subagent_model`");
    expect(skill).toContain("do not imitate it");
    expect(skill).toContain("Never use the `declare` modifier");
    expect(skill).toContain("`noUncheckedIndexedAccess` off");
    expect(skill).toContain("needs no guard");
    expect(skill).toContain("No `export` statements");
    expect(skill).toContain("No `import` statements");
    expect(skill).toContain("compile-time string\n  literal");
    expect(skill).toContain("standalone\n  statement");
    expect(skill).toContain("Two markers\n  with the same name are one phase");
    expect(skill).toContain("unique within the\n  run");
    expect(skill).toContain("Model-side errors never reach the script");
    expect(skill).toContain("`ContextLimit`");
    expect(skill).toContain("Never put the same content in both");
    expect(skill).toContain("never\n  paste the script a second time");
    expect(skill).toContain("### 16.4 `AmendWorkflow`");
    expect(skill).toContain("`script_unchanged`");
    // The inheritance rules in fixed order: script first (neither source field given), concurrency, subagent model; the in-place concurrency sentence sits right next to the concurrency
    // field (docs/dynamic-workflow/launch.md "What the model is told", carried by the skill since 2026-09-21).
    const amend = skill.slice(skill.indexOf("### 16.4 `AmendWorkflow`"), skill.indexOf("### 16.5"));
    const keptScript = amend.indexOf("Omit both to keep the predecessor's script");
    const limit = amend.indexOf("- `max_concurrency`: omit to keep the predecessor's limit");
    const inPlace = amend.indexOf("retunes that run in place");
    const model = amend.indexOf("- `subagent_model`: omit to keep the predecessor's choice");
    expect(keptScript).toBeGreaterThan(-1);
    expect(keptScript).toBeLessThan(limit);
    expect(limit).toBeLessThan(inPlace);
    expect(inPlace).toBeLessThan(model);
    expect(amend).toContain("`path` or `script`, never both. `path` is the usual form");
    expect(skill).toContain("picks that\nask up where it left off");
    // The precise cache rule (docs/dynamic-workflow/launch.md "What the model is told"): after the first workspace write, only asks of subagents that have
    // read/run go live; answer-only asks keep hitting. Section 13 once said "everything runs live afterwards", contradicting the
    // description; with the description shortened, the skill is the only source, and both places must say the same thing.
    expect(skill).toContain("**How the cache works.**");
    expect(skill).toContain("Asks that only\nanswered keep settling from the cache");
    expect(skill).not.toContain(
      "every ask to any subagent runs live even if its text is unchanged",
    );
    expect(skill).toContain("### 16.5 `SaveWorkflow`");
    expect(skill).toContain("Never unsolicited");
    expect(skill).toContain("`script_path`");
    expect(skill).toContain("### 16.6 `EvalWorkflowSnippet`");
    expect(skill).toContain("do not exist here and\n  fail typechecking");
  });

  it("never restates the facade outside its marked block", async () => {
    for (const { name, text } of await readAllContent()) {
      // The marked block (section 16.2) is the only ambient declaration source. A `declare ` in the body means a signature was copied in,
      // and means the model sees two copies, one of which will drift.
      expect(text, name).not.toMatch(/\bdeclare\s/);
      // RULES already bans all three; appearing in an example is demonstrating a violation.
      expect(text, name).not.toMatch(/^\s*import\s/m);
      expect(text, name).not.toMatch(/^\s*export\s/m);
    }
  });

  it("mentions only facade members that actually exist", async () => {
    for (const { name, text } of await readAllContent()) {
      for (const [, container, member] of text.matchAll(
        // artifact joins the scan face: four of the artifact member names (file/markdown/chart/table/metrics/board)
        // are ordinary English words, so a one-letter typo in the body is not as conspicuous as `glob`. The prose form `artifact.*`
        // cannot match (`*` is not an identifier-leading char), so only real calls get checked.
        /\b(artifact|files|git|world)\.([A-Za-z_$][\w$]*)/g,
      )) {
        expect(FACADE_DTS, `${name}: ${container}.${member}`).toContain(`${member}(`);
      }
    }
  });

  it("teaches world.run and the EvalWorkflowSnippet pre-flight (amendment 1)", async () => {
    // docs/dynamic-workflow/authoring.md "The skill": deterministic gating belongs to world.run, snippet precheck to
    // EvalWorkflowSnippet. If the body loses either, the guidance face silently collapses back to "all effects outsourced to actors".
    const skill = await readSkillFile("SKILL.md");
    expect(skill).toContain("world.run");
    expect(skill).toContain("EvalWorkflowSnippet");
    const patterns = await readSkillFile("patterns.md");
    expect(patterns).toContain("world.run");
  });

  // docs/dynamic-workflow/authoring.md "The guidance". Artifacts are the only channel a run hands things to the user, and the
  // facade gives only signatures: without section 9, the model would keep leaving subagent-produced pdf files in the workspace, or stuff the same
  // markdown into both return and an artifact. Three positive assertions pin the judgment basis of the three member kinds.
  it("teaches artifact delivery: file, markdown and the report-fed dashboard (amendment 6)", async () => {
    const skill = await readSkillFile("SKILL.md");
    expect(skill).toContain("**Deliver artifacts.**");
    expect(skill).toContain('report(item, "perf")');
    expect(skill).toContain("compile-time string literals");
    // A refusal is catchable, and the refusal moment is exactly when the gap goes back to the subagent - the only control-flow teaching point of the artifact family.
    expect(skill).toContain("reject catchably");
  });

  it("teaches no persona knob: neither a tool profile nor a model tier (amendments 7–8)", async () => {
    // docs/dynamic-workflow/authoring.md: `tools` and model tiers have both retired. Either appearing in the skill body again
    // teaches a member that does not compile; the "read-only" phrasing is banned along with them - every subagent has the full work toolset,
    // and not changing files is what the ask says, not what a tier guarantees. Since 2026-09-26 a persona may name a **concrete** model
    // ("Choosing a model per subagent"), so `model:` itself is legal; only the tier words are banned.
    for (const { name, text } of await readAllContent()) {
      expect(text, `${name}: persona tools`).not.toMatch(/\btools:\s*"/);
      expect(text, `${name}: persona model tier`).not.toMatch(
        /\bmodel:\s*"(lite|main|fast|strong)"/,
      );
      // `"none"` is not in the list: ordinary strings like `let feedback = "none"` are legal examples.
      expect(text, `${name}: tool profile vocabulary`).not.toMatch(
        /ToolProfile|"readonly"|read-only subagent/,
      );
    }
  });

  // docs/dynamic-workflow/authoring.md "The skill": pipelining is the default posture - each item enters the next stage as soon as it finishes,
  // waiting for all only where the next step needs every item. Before 2026-09-30, section 7 was titled "join only when data needs everyone",
  // reading like "fewer barriers" rather than "pipeline by default"; the scripts the model wrote accordingly had one barrier per stage.
  it("teaches pipelining as the default and a join as the exception", async () => {
    const skill = await readSkillFile("SKILL.md");
    expect(skill).toContain(
      "## 7. Pipeline by default; join only where the next step needs every item",
    );
    expect(skill).toContain("each item moves on the moment it is ready");
    expect(skill).toContain("**Decide, at every hand-off, how an item leaves its stage:**");
    expect(skill).toContain("a join, with a comment saying what needs every item");
    // Section 2 lists it as one of the topology decisions, section 3 lists it in the pre-submit self-check.
    expect(skill).toContain("**Where each item goes next.**");
    expect(skill).toContain("at every `Promise.all`\nask whether the next step needs every item");
    const patterns = await readSkillFile("patterns.md");
    expect(patterns).toContain("**Start with the pipeline shapes.**");
    expect(patterns).toContain("## 6. Staged handoff with typed results");
    // The routing pattern (#13) used to be two barriers: triage everything first, then answer everything. Triage and answer pair one-to-one, so chain them per item.
    expect(patterns).not.toContain('phase("Decide which model each question needs")');
    expect(patterns).toContain(
      'phase("Route each question to the model it needs and answer it there")',
    );
  });

  // docs/dynamic-workflow/authoring.md "Choosing a model per subagent": two spellings, one routing pattern,
  // pinned once each in the skill body and patterns.md; the routing script itself carries `<!-- compile -->`, verified by the compile guard below.
  it("teaches the per-subagent model: a literal, a model() table, and routing by a typed key", async () => {
    const skill = await readSkillFile("SKILL.md");
    expect(skill).toContain("**Per-subagent model**");
    expect(skill).toContain('agent("judge", { model: "GLM-5.3-Flash" })');
    expect(skill).toContain("`ListModels`");
    expect(skill).toContain("(`patterns.md` #13)");
    const patterns = await readSkillFile("patterns.md");
    expect(patterns).toContain("## 13. Model routing");
    expect(patterns).toContain("model: MODELS[route.tier]");
  });

  it("does not leak the other Workflow API's vocabulary", async () => {
    // These identifiers belong to another Workflow tool API, not this facade. If they leak in, scripts fail to compile,
    // and the diagnostics only say "pipeline not found", reading like a facade gap rather than "you misremembered which API".
    const foreign = [
      /\bpipeline\(/,
      /\bparallel\(/,
      // The deleted run-level `budget` globals (remainingTokens / remainingNodes) and the same-name reads of the other API must not
      // appear. The persona `budget: { webSearch }` (authoring.md "A subagent search budget") is a legal
      // spelling, so only these reads are banned, not the whole word.
      /\bbudget\s*\(/,
      /\bbudget\.remaining/,
      /\bremaining(Tokens|Nodes)\b/,
      /\bdeclare const budget\b/,
      /\bagentType\b/,
      /\bisolation:/,
      /\beffort:/,
      /\bschema:/,
    ];
    for (const { name, text } of await readAllContent()) {
      for (const pattern of foreign) {
        expect(text, `${name}: ${String(pattern)}`).not.toMatch(pattern);
      }
    }
  });

  it("uses phase() in the dwf marker form, never the other Workflow API's", async () => {
    // `phase(` used to be in the foreign list above (both APIs have a phase); once dwf gained phase markers it became
    // a true facade member, the blacklist turned false-positive, and the only grouping teaching face was locked out. Now a positive assertion: any occurrence
    // must be the marker shape `phase("literal")`. The two APIs call shapes are nearly identical, so the real discriminating power
    // lives elsewhere - the sibling foreign items (pipeline/parallel/schema:…) stay, and the compile guard below makes
    // any non-dwf phase usage blow up on the real compiler.
    for (const { name, text } of await readAllContent()) {
      for (const [call] of text.matchAll(/\bphase\([^)]*\)/g)) {
        expect(call, `${name}: ${call}`).toMatch(/^phase\("[^"]+"\)$/);
      }
    }
  });

  // docs/dynamic-workflow/authoring.md "The skill": gates must match the scale of the task acceptance criteria - inventory the repo
  // check faces first, the fast layer drives the loop, the strongest layer decides the exit; the examples themselves must not be weak gates (section 8 gates only cargo test,
  // examples #4 treats `lake env lean` as the real checker).
  it("teaches gate adequacy: survey the repository's checks, strongest tier decides the exit", async () => {
    const skill = await readSkillFile("SKILL.md");
    expect(skill).toContain("**Choose the gate before you write it.**");
    expect(skill).toContain("**Gate at the task's scale.**");
    expect(skill).toContain("Run the end-to-end suite once before handing over");
    // The section 8 optimization loop: unit tests drive the rounds, bench decides the winner, not "measure the baseline once and never test again".
    expect(skill).toContain('phase("Measure whether it is actually faster")');
    expect(skill).not.toContain('phase("Verify it actually works")');

    const patterns = await readSkillFile("patterns.md");
    expect(patterns).toContain('!check.stderr.includes("sorry")');
    expect(patterns).toContain("Build the whole project once before handing over");

    const examples = await readSkillFile("examples.md");
    expect(examples).toContain("Run the whole test suite once over the migrated tree");
    expect(examples).toContain("Build the whole project with the new proof");
    expect(examples).toContain("Run the property tests for real");
  });

  // docs/dynamic-workflow/authoring.md "The skill": explicit workflow requests default to thick, discoveries must pass independent confirmation
  // with unconfirmed ones kept labeled, and the final return takes report shape. All three are wording guards against the next polish erasing the rebalance.
  it("teaches verify-before-report, the unconfirmed label, and the report shape", async () => {
    const skill = await readSkillFile("SKILL.md");
    expect(skill).toContain("## The bar: first-class, expert-level work");
    expect(skill).toContain("## 3. Fresh eyes");
    expect(skill).toContain("Ask for failures, not approval.");
    expect(skill).toContain("An explicit workflow request is a request for depth");
    expect(skill).toContain(
      "**Verify before you report, in proportion to what a wrong claim costs.**",
    );
    expect(skill).toContain("`unconfirmed`");
    expect(skill).toContain("interface WorkflowReport");
    expect(skill).toContain("notCovered");
    expect(skill).not.toContain("not to your ambition");

    const patterns = await readSkillFile("patterns.md");
    expect(patterns).toContain("confirmer-");
    const examples = await readSkillFile("examples.md");
    expect(examples).toContain("conclusion:");
    expect(examples).toContain("notCovered:");
  });

  // docs/dynamic-workflow/authoring.md "The skill": verification proportional to cost, per-item pipelining between stages
  // instead of blanket Promise.all barriers, and stopping to amend on the spot when a discovery script errs. All three were once behaviors the skill itself taught
  // (72 runs on this machine: 0 scripts pipelined per item, 37 set full barriers before the verification stage, 0 amends of cancelled predecessors),
  // so pin both the new phrasing and keep the old examples (review all files first, then confirm all discoveries) from coming back.
  it("teaches proportional verification, per-item streaming, and mid-run repair (amendment 10)", async () => {
    const skill = await readSkillFile("SKILL.md");
    // Since 2026-09-30, section 7 is titled "pipeline by default" (see the previous case); the per-item chaining rule lives in the **Chaining.** section.
    expect(skill).toContain("**Chaining.** When two stages map one to one");
    expect(skill).toContain("**Not inside a concurrent fan-out callback.**");
    expect(skill).toContain("Three things that look like verification and are waste.");
    expect(skill).toContain("**Repair a run while it is still going.**");
    expect(skill).toContain("`Promise.allSettled`");
    // The full example (in examples.md section 5 since 2026-09-21) pipelines per item: the confirmer chain follows each file review, names carrying paths
    // and ordinals; the old barrier-style phase names no longer appear. SKILL.md section 11 keeps only the pointer.
    expect(skill).toContain("## 11. A complete example");
    expect(skill).toContain("`${SPARK_SKILL_DIR}/examples.md` §5");
    const movedExample = await readSkillFile("examples.md");
    expect(movedExample).toContain("## 5. Changed-file review with confirmation as reviews land");
    expect(movedExample).toContain("confirmer-${p}-${index}");
    expect(movedExample).not.toContain(
      'phase("Confirm each kept finding independently and report it")',
    );
    // The outdated cache-gate phrasing (tool tiers retired 2026-09-12) must not come back.
    for (const { name, text } of await readAllContent()) {
      expect(text, name).not.toMatch(/first subagent with tools/i);
    }

    const patterns = await readSkillFile("patterns.md");
    expect(patterns).toContain("## 10. Per-item pipeline");
    expect(patterns).toContain("A queue is not a barrier");
    const examples = await readSkillFile("examples.md");
    expect(examples).toContain(
      'phase("Judge each candidate and confirm the real ones as they are judged")',
    );
    expect(examples).not.toContain('phase("Confirm each survivor by reproducing it")');
  });

  // Script files (docs/dynamic-workflow/launch.md "Script files"): every submitted script has a disk file;
  // an inline script is written by the tool into `.spark/workflow-drafts/<slug>.dwf.ts`, diagnostics come with file line numbers, and every later
  // amend is "edit that file + resubmit with `path`". These three sentences are load-bearing and must be verbatim in the skill: once the model goes back to
  // re-pasting the whole script, it hits both measured costs at once - a roughly twenty-thousand-token script re-streaming gets stuck by some providers,
  // and when a run truly errs, the script body has often already been compacted out of context, with only the file remaining.
  it("teaches the script-file loop: edit the file, resubmit by path", async () => {
    const skill = await readSkillFile("SKILL.md");
    expect(skill).toContain(".spark/workflow-drafts/");
    expect(skill).toContain("{path}:L{line}:C{column} {message}");
    expect(skill).toContain(
      "**Edit that file and resubmit with `path`. Do not paste the script inline again**",
    );
    // An errored run is amended by file too: the notification and GetWorkflowRun give scriptPath, AmendWorkflow takes path.
    expect(skill).toContain("edit the run's script file, which the notification names,");
    expect(skill).toContain("**Every run remembers its script file, so a revision is an `Edit`.**");
    expect(skill).toContain("`scriptPath`");
    // The drafts directory is approval-free, otherwise the model would think editing a file also waits for the user to click confirm, and go back to pasting scripts.
    expect(skill).toContain("**Editing a draft asks nothing.**");
    // The second source of EvalWorkflowSnippet.
    expect(skill).toContain("or as `path` to a file holding it");
    // The old "start over wholesale" phrasing must not flow back.
    for (const { name, text } of await readAllContent()) {
      expect(text, name).not.toMatch(/call\s+`CreateWorkflow` again/);
      expect(text, name).not.toMatch(/resubmit with `AmendWorkflow`\./);
    }
  });

  // The 2026-09-07 user ruling (docs/dynamic-workflow/authoring.md "The skill"): user-visible text is taught as
  // one principle of "say it like telling a colleague" plus paired English-Chinese examples, without a banned-word list. Also pin one correction: the analyzer has no
  // "unordered asks on one subagent" warning (diagnostic set 9001/9003/9004/9005/9006), so the skill must not claim the compiler warns.
  // 2026-09-08 user field test: the model translated "cold read" / "fresh eyes" from the skill verbatim into Chinese and wrote them into
  // phase names and subagent names. The body now says independent read, the section 9 table gained paired examples, and the example subagent is no longer called cold-reviewer.
  it("teaches writing for the user, and does not claim an analyzer warning", async () => {
    const skill = await readSkillFile("SKILL.md");
    expect(skill).toMatch(/^## \d+\. Write for the user$/m);
    expect(skill).toContain("文件评审阶段");
    expect(skill).toContain("The language travels through your asks");
    expect(skill).toContain("独立评审员");
    expect(skill).toContain("冷读方案");

    for (const { name, text } of await readAllContent()) {
      expect(text, name).not.toMatch(/compiler warns/i);
      // The table Not column deliberately keeps those two words as counterexamples; only the body outside the table is checked.
      expect(text.replace(/^\| .*$/gm, ""), name).not.toMatch(/cold[- ]read|cold-reviewer/i);
    }
  });

  it("names CreateWorkflow explicitly wherever it routes", async () => {
    // The legacy script/expert `Workflow` tool still exists (core/src/tool/handlers/workflow.ts),
    // sharing the word "workflow" with dwf. So the body must name CreateWorkflow, never "the workflow tool".
    for (const { name, text } of await readAllContent()) {
      expect(text, name).toContain("CreateWorkflow");
      expect(text, name).not.toMatch(/\bthe workflow tool\b/i);
    }
  });

  // The strongest guard: example scripts pass the real compiler. Identifier matching only proves "the name exists"; compiling proves "this script truly runs".
  // Only blocks explicitly marked `<!-- compile -->` are checked - patterns.md fragments deliberately omit interface declarations and are not complete scripts;
  // telling the two apart by a heuristic ("compiles if it contains return") would sooner or later wave a real error through as a fragment.
  it("compiles every script block marked as complete", async () => {
    const marked: { file: string; index: number; source: string }[] = [];
    for (const { name, text } of await readAllContent()) {
      const blocks = [...text.matchAll(/<!-- compile -->\n```ts\n([\s\S]*?)```/g)];
      blocks.forEach((match, index) => {
        marked.push({ file: name, index, source: match[1] });
      });
    }

    // The SKILL.md full example + the section 9 report shape + the section 9 artifact-publish example + the four examples.md scripts.
    // Dropping below 6 means a marker was deleted by mistake - which would silently degrade this guard into a vacuous assertion.
    // The lower-bound history: 4 (first version) -> 5 (the Amendment 1 world.run example) -> 6 (the Amendment 6 artifact example).
    expect(marked.length).toBeGreaterThanOrEqual(6);

    for (const { file, index, source } of marked) {
      const result = compileWorkflowScript(source);
      expect(result.diagnostics, `${file} block #${index}`).toEqual([]);
      expect(result.ok, `${file} block #${index}`).toBe(true);
      // Compilation runs only typecheck and cannot see authoring diagnostics (world.run literals, phase marker shape, actor
      // duplicate names / fan-out static names). And the CreateWorkflow / SaveWorkflow handlers first pass
      // analyzeScript, refusing submission on `!ok` - so "the example compiles" once did not equal "the model copying it can submit".
      // After 2026-08-31 amend-resume made the actor name the unique identity key, this seam really leaked: every
      // fan-out in the skill read `agent("reviewer")`, all 9006. With this pass added, the guard aligns with the real submission gate.
      const analyzed = analyzeWorkflowScript(source);
      expect(analyzed.diagnostics, `${file} block #${index} (analyze)`).toEqual([]);
      expect(analyzed.ok, `${file} block #${index} (analyze)`).toBe(true);
    }
  });
});

/**
 * The gray gate (docs/dynamic-workflow/launch.md "Gray release") locates skill assets by **directory name**, and a rename inside the skill package
 * raises no type error, so the gate would silently go dead. Here the name is pinned against real files.
 */
describe("gray release gate names stay pinned to the real bundled assets", () => {
  function bundledRoots(): SkillRoot[] {
    return resolveBundledSkillRoots({ cliStorageRoot: join(tmpdir(), "forge-unused-cli-storage") });
  }

  it("内置技能包解析到真实的 skills 目录，且剔除路径正好落在 dynamic-workflows SKILL.md 上", () => {
    const roots = bundledRoots();
    expect(roots).toEqual([
      {
        path: join(PACK_ROOT, "skills"),
        priority: expect.any(Number),
        scope: "system",
        source: "bundled",
      },
    ]);
    expect(collectDynamicWorkflowDisabledSkillPaths(roots)).toEqual([join(SKILL_DIR, "SKILL.md")]);
  });

  /**
   * Run the real NodeSkillAdapter end to end, reproducing the create-app assembly: builtin skill roots and plugin skill roots side by side,
   * the adapter compares SKILL.md absolute paths against disabledPaths at discovery. If any assumption breaks, this case goes red at once,
   * instead of the gray gate silently going dead.
   */
  describe("real NodeSkillAdapter discovery", () => {
    const guidePluginRoot: SkillRoot = {
      path: GUIDE_PLUGIN_SKILLS_ROOT,
      priority: 0,
      scope: "system",
      source: "plugin",
    };

    async function discoveredSkills(
      disabledPaths: string[],
    ): Promise<Array<{ name: string; source: string }>> {
      const adapter = createNodeSkillAdapter({ disabledPaths });
      const outcome = await adapter.discoverSkills({
        workingDirectory: PACK_ROOT,
        roots: [guidePluginRoot, ...bundledRoots()],
      });
      return outcome.skills.map((skill) => ({ name: skill.name, source: skill.source }));
    }

    it("灰度开启（无门禁路径）时目录里有 dynamic-workflows，且来源是 bundled", async () => {
      await expect(discoveredSkills([])).resolves.toContainEqual({
        name: SKILL_NAME,
        source: "bundled",
      });
    });

    it("灰度关闭时 dynamic-workflows 消失，插件技能仍在", async () => {
      const skills = await discoveredSkills(
        collectDynamicWorkflowDisabledSkillPaths(bundledRoots()),
      );
      const names = skills.map((skill) => skill.name);
      expect(names).not.toContain(SKILL_NAME);
      // The reverse assertion: the gate removes only one SKILL.md; other roots are not implicated.
      expect(names).toContain("forge-configuration-guide");
      expect(names.length).toBeGreaterThan(1);
    });
  });
});
