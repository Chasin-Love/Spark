import { describe, expect, it } from "vitest";
import { analyzeWorkflowScript } from "../src/index.js";
import { MODEL_REFERENCE_CODE } from "../src/analysis/actor-models.js";
import { lowerWorkflowScript } from "../src/lowering/index.js";

// The closedness of the subagent model-name set (9010, docs/dynamic-workflow/authoring.md "Choosing a model per
// subagent"). The rule judges the **type** of the persona `model` property: only a ModelRef, a string-literal type, or a
// union of them is accepted; each accepted literal enters `modelReferences`, and the launch tool resolves all names from it before the confirmation window.

function analyze(scriptText: string) {
  const result = analyzeWorkflowScript(scriptText);
  const hits = result.diagnostics.filter((d) => d.code === MODEL_REFERENCE_CODE);
  return { hits, result };
}

/** A clean script: no diagnostics at all, returns the collected names (in appearance order, duplicates kept). */
function namesOf(scriptText: string): string[] {
  const { result } = analyze(scriptText);
  expect(result.diagnostics).toEqual([]);
  expect(result.ok).toBe(true);
  return result.modelReferences.map((ref) => ref.name);
}

describe("persona model: accepted forms", () => {
  it("an inline string literal", () => {
    expect(
      namesOf(`const a = agent("评审员", { system: "s", model: "GLM-5.3-Flash" });\nreturn 1;`),
    ).toEqual(["GLM-5.3-Flash"]);
  });

  it("keeps the name verbatim, reasoning level and provider included", () => {
    expect(
      namesOf(
        `agent("a", { model: "zhipu/GLM-5.3$high" });\nagent("b", { model: " GLM-5.3 " });\nreturn 1;`,
      ),
    ).toEqual(["zhipu/GLM-5.3$high", " GLM-5.3 "]);
  });

  it("a const bound to a literal, and a ternary between two literals", () => {
    const names = namesOf(
      `const FLASH = "GLM-5.3-Flash";\n` +
        `const hard = args.hard === true;\n` +
        `agent("a", { model: FLASH });\n` +
        `agent("b", { model: hard ? "GLM-5.3$high" : FLASH });\n` +
        `return 1;`,
    );
    // The union member order is the checker (type-id order), not source order: assert only the set and the counts.
    expect([...names].sort()).toEqual(["GLM-5.3$high", "GLM-5.3-Flash", "GLM-5.3-Flash"]);
  });

  it("a shorthand property bound to a literal const", () => {
    expect(namesOf(`const model = "GLM-5.3-Flash";\nagent("a", { model });\nreturn 1;`)).toEqual([
      "GLM-5.3-Flash",
    ]);
  });

  it("a persona object declared as const", () => {
    expect(
      namesOf(
        `const persona = { system: "s", model: "GLM-5.3-Flash" } as const;\nagent("a", persona);\nreturn 1;`,
      ),
    ).toEqual(["GLM-5.3-Flash"]);
  });

  it("routing through a model() table: every declared name is collected once per call", () => {
    const script =
      `const MODELS = { light: model("GLM-5.3-Flash"), strong: model("GLM-5.3$high") };\n` +
      `interface Route { tier: "light" | "strong" }\n` +
      `const route = await agent("分诊", { model: MODELS.light }).ask<Route>("pick");\n` +
      `const answer = await agent("答复者", { model: MODELS[route.tier] }).ask("go");\n` +
      `return answer;`;
    const { result } = analyze(script);
    expect(result.diagnostics).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.modelReferences).toEqual([
      { name: "GLM-5.3-Flash", line: 1, column: 31 },
      { name: "GLM-5.3$high", line: 1, column: 63 },
    ]);
    // Analysis still produces the graph: models are not part of the graph.
    expect(result.graph).toBeDefined();
  });

  it("a ModelRef passed through a helper function parameter", () => {
    const names = namesOf(
      `const LIGHT = model("GLM-5.3-Flash");\n` +
        `function judge(name: string, m: ModelRef) { return agent(name, { model: m }); }\n` +
        `await judge("a", LIGHT).ask("x");\n` +
        `return 1;`,
    );
    expect(names).toEqual(["GLM-5.3-Flash"]);
  });

  it("a literal union answered by a router (the schema pins the enum)", () => {
    const names = namesOf(
      `interface Route { model: "GLM-5.3" | "GLM-5.3-Flash" }\n` +
        `const r = await agent("分诊").ask<Route>("pick");\n` +
        `await agent("答复者", { model: r.model }).ask("go");\n` +
        `return 1;`,
    );
    expect([...names].sort()).toEqual(["GLM-5.3", "GLM-5.3-Flash"]);
  });

  it("no model anywhere: nothing collected, string personas skipped", () => {
    expect(
      namesOf(`agent("a");\nagent("b", "You review.");\nagent("c", { system: "s" });\nreturn 1;`),
    ).toEqual([]);
  });

  it("a spread persona whose model is a literal type", () => {
    expect(
      namesOf(
        `const base = { model: "GLM-5.3-Flash" } as const;\nagent("a", { ...base, system: "s" });\nreturn 1;`,
      ),
    ).toEqual(["GLM-5.3-Flash"]);
  });
});

describe("persona model: rejected forms (9010)", () => {
  const expectRejected = (script: string, line: number) => {
    const { hits, result } = analyze(script);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.line).toBe(line);
    expect(result.ok).toBe(false);
    // Sitting alongside world.run / phase: no graph produced.
    expect(result.graph).toBeUndefined();
    return hits[0]!;
  };

  it("a let binding widens to string", () => {
    const hit = expectRejected(`let m = "GLM-5.3-Flash";\nagent("a", { model: m });\nreturn 1;`, 2);
    expect(hit.message).toContain("'string'");
    expect(hit.message).toContain("model(");
  });

  it("a persona object built into a variable (its model widens)", () => {
    const hit = expectRejected(
      `const persona = { system: "s", model: "GLM-5.3-Flash" };\nagent("a", persona);\nreturn 1;`,
      2,
    );
    expect(hit.message).toContain("as const");
  });

  it("a template with a hole", () => {
    expectRejected(
      `const v = args.v as string;\nagent("a", { model: \`GLM-\${v}\` });\nreturn 1;`,
      2,
    );
  });

  it("a parameter typed AgentPersona (its model could be any string)", () => {
    expectRejected(
      `function make(p: AgentPersona) { return agent("a", p); }\nawait make({ system: "s" }).ask("x");\nreturn 1;`,
      1,
    );
  });

  it("a model name computed from a subagent's answer", () => {
    expectRejected(
      `const name = await agent("分诊").ask("which model?");\nagent("b", { model: name });\nreturn 1;`,
      2,
    );
  });

  it("one bad branch of a conditional persona is enough", () => {
    expectRejected(
      `const s = args.s as string;\nagent("a", args.x ? { model: "GLM-5.3" } : { model: s });\nreturn 1;`,
      2,
    );
  });

  it("model() with a non-literal, an empty literal, or no argument", () => {
    const { hits, result } = analyze(
      `const v = args.v as string;\nconst a = model(v);\nconst b = model("  ");\nreturn 1;`,
    );
    expect(hits.map((h) => h.line)).toEqual([2, 3]);
    expect(hits[0]?.message).toContain("string literal");
    expect(result.modelReferences).toEqual([]);
  });

  it("an empty string literal as the model", () => {
    expectRejected(`agent("a", { model: "" });\nreturn 1;`, 1);
  });

  it("ModelRef used as a value (it does not exist at run time)", () => {
    const { hits } = analyze(
      `const m = model("GLM-5.3");\nconst isRef = (m as unknown) instanceof ModelRef;\nreturn isRef;`,
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]?.line).toBe(2);
    expect(hits[0]?.message).toContain("only as a type");
  });

  it("a ModelRef cannot be forged by an object literal or new (TypeScript errors, not 9010)", () => {
    const literal = analyzeWorkflowScript(
      `agent("a", { model: { modelRef: undefined as never } });\nreturn 1;`,
    );
    expect(literal.ok).toBe(false);
    expect(literal.diagnostics.some((d) => d.code !== MODEL_REFERENCE_CODE)).toBe(true);
    const constructed = analyzeWorkflowScript(`const m = new ModelRef();\nreturn 1;`);
    expect(constructed.ok).toBe(false);
  });

  it("aliasing model() is facade misuse (9001), not a way around 9010", () => {
    const result = analyzeWorkflowScript(
      `const m = model;\nagent("a", { model: m("x") });\nreturn 1;`,
    );
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]?.code).toBe(9001);
  });

  it("names are still collected next to other authoring diagnostics", () => {
    const { result } = analyze(
      `let m = "x" as string;\nagent("a", { model: m });\nagent("b", { model: "GLM-5.3" });\nreturn 1;`,
    );
    expect(result.ok).toBe(false);
    expect(result.modelReferences.map((r) => r.name)).toEqual(["GLM-5.3"]);
  });
});

describe("lowering model()", () => {
  it('erases model("x") to the string itself and leaves the persona object alone', () => {
    const result = lowerWorkflowScript(
      `const MODELS = { light: model("GLM-5.3-Flash") };\n` +
        `const a = agent("评审员", { system: "s", model: MODELS.light });\n` +
        `const b = agent("写手", { model: "GLM-5.3$high" });\n` +
        `return 1;`,
    );
    expect(result.ok).toBe(true);
    const code = result.lowered!.code;
    expect(code).toContain(`light: "GLM-5.3-Flash"`);
    expect(code).not.toMatch(/\bmodel\(/);
    expect(code).toContain(`model: MODELS.light`);
    expect(code).toContain(`model: "GLM-5.3$high"`);
    expect(code).not.toContain("ModelRef");
  });

  it("the lowered code runs: a ModelRef is its name at run time", async () => {
    const result = lowerWorkflowScript(
      `const MODELS = { light: model("GLM-5.3-Flash"), strong: model("GLM-5.3") };\n` +
        `const pick: "light" | "strong" = args.hard === true ? "strong" : "light";\n` +
        `agent("答复者", { model: MODELS[pick] });\n` +
        `return 1;`,
    );
    expect(result.ok).toBe(true);
    const personas: unknown[] = [];
    const host = {
      args: { hard: true },
      createActor: (_site: string, _name: string, persona: unknown) => {
        personas.push(persona);
        return "local#1";
      },
    };
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
      ...params: string[]
    ) => (host: unknown) => Promise<unknown>;
    await new AsyncFunction("__host", result.lowered!.code)(host);
    expect(personas).toEqual([{ model: "GLM-5.3" }]);
  });
});
