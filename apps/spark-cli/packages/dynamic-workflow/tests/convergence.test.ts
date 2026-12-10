import { describe, expect, it } from "vitest";
import { analyzeWorkflowScript, collectSites, createWorkflowProgram, interpret } from "../src/index.js";
import { corpusDiagnostics } from "./helpers/analysis-corpus.js";

/**
 * Fixpoint convergence pins (docs/analysis.md, "Convergence": the canonical-heap rule).
 *
 * The taint fixpoint is gen-only over a finite lattice, so the only way it fails to settle
 * is a transfer that reports a change every pass without the state growing: a persistent
 * merge INTO a value that is recreated each pass. Each case here is a shape that once did
 * exactly that. The assertion is the analysis completing at all — `analyzeWorkflowScript`
 * throws at ITERATION_CAP — plus, where the fix changed what the graph can see, the fact it
 * now sees.
 */

function analyze(script: string) {
  const result = analyzeWorkflowScript(script);
  expect(corpusDiagnostics(result.diagnostics)).toEqual([]);
  const causality = result.causality;
  if (causality === undefined) throw new Error("expected a causality graph");
  return { causality, result };
}

const hasEdge = (edges: ReadonlyArray<{ from: string; to: string }>, from: string, to: string): boolean =>
  edges.some((edge) => edge.from === from && edge.to === to);

describe("convergence — container literals are allocation-site places", () => {
  it("converges when a callee writes a NEW field through a parameter bound to an inline object literal", () => {
    // The minimal shape: nothing here is exotic. Before literals had a persistent place this
    // failed on every analyzer generation since 2026-08-17.
    analyze(`
function tag(box: { name: string; note?: string }, t: string): void { box.note = t; }
const t = await agent("s").ask<string>("q");
tag({ name: "x" }, t);
return t;
`);
  });

  it("converges for an inline array literal mutated by the callee", () => {
    analyze(`
function fill(xs: string[], t: string): void { xs.push(t); }
const t = await agent("s").ask<string>("q");
fill([], t);
return t;
`);
  });

  it("converges when the write-back carries no taint at all", () => {
    // The re-reported change was the write-back's own doing, not the data it carried.
    analyze(`
function tag(box: { name: string; note?: string }, t: string): void { box.note = t; }
tag({ name: "x" }, "plain");
return await agent("s").ask<string>("q");
`);
  });

  it("converges for a nested literal argument written through two levels", () => {
    analyze(`
function deep(p: { inner: { items: string[] } }, t: string): void { p.inner.items.push(t); }
const t = await agent("s").ask<string>("q");
deep({ inner: { items: [] } }, t);
return t;
`);
  });

  it("makes the field written on the literal visible through the reference the callee returns", () => {
    // Persistence is not only about termination: the note now survives to the reader.
    const { causality } = analyze(`
function tag(box: { name: string; note?: string }, t: string): { name: string; note?: string } {
  box.note = t;
  return box;
}
const t = await agent("writer").ask<string>("draft");
const r = tag({ name: "x" }, t);
return agent("reader").ask<string>(\`use \${r.note}\`);
`);
    expect(hasEdge(causality.edges, "ask#1", "ask#2")).toBe(true);
  });

  it("keeps a literal's field that stores a live place aliased to that place", () => {
    // `{ box }` stores box's slot itself; the persistent literal place must not turn that alias
    // into a copy on later passes (heap-aliasing-param-literal-wrap pins the golden).
    const { causality } = analyze(`
const box: { f: string } = { f: "" };
async function poke(p: { box: { f: string } }): Promise<void> {
  p.box.f = await agent("writer").ask<string>("secret");
}
await poke({ box });
return agent("reader").ask<string>(\`use \${box.f}\`);
`);
    expect(hasEdge(causality.edges, "ask#1", "ask#2")).toBe(true);
  });

  it("re-evaluates the literal every pass (a site inside it is never short-circuited)", () => {
    // The place is reached only through evaluation, never through resolvePlace, so the ask
    // nested in the literal keeps its node and its edge.
    const { causality } = analyze(`
const seed = await agent("seed").ask<string>("s");
const bundle = { text: await agent("writer").ask<string>(seed), tag: "x" };
return agent("reader").ask<string>(bundle.text);
`);
    expect(hasEdge(causality.edges, "ask#1", "ask#2")).toBe(true);
    expect(hasEdge(causality.edges, "ask#2", "ask#3")).toBe(true);
  });
});

describe("convergence — the keystone-leak family (recorded real scripts, 2026-09-03)", () => {
  // Seven recorded workflows stopped converging when a library member call started dispatching
  // on tracked functions carried by its receiver: the keystone pot had leaked the callback
  // itself into the result of `sort(cmp)` / `JSON.parse(text, reviver)`, so a later
  // `top.push({ … })` applied the callback with the literal as its actual and hit the
  // write-back above. Two independent tightenings close the path (the pot strips callables,
  // library members never dispatch on receiver fns); the literal place removes the cliff.
  it("sort comparator, then push of a literal into the sorted result", () => {
    analyze(`
interface C { name: string; confidence: number }
const candidates = await agent("s").ask<C[]>("q");
const top = candidates.sort((a, b) => b.confidence - a.confidence);
top.push({ name: "x", confidence: 0.5 });
return top;
`);
  });

  it("JSON.parse reviver (no registry entry), then push of a literal", () => {
    analyze(`
interface C { name: string; confidence: number }
const text = await agent("s").ask<string>("q");
const top = JSON.parse(text, (k, v) => v) as C[];
top.push({ name: "x", confidence: 0.5 });
return top;
`);
  });

  it("String.replace callback, then a literal pushed into a sibling field", () => {
    analyze(`
interface C { name: string; confidence: number }
const text = await agent("s").ask<string>("q");
const holder = { items: [] as C[], text: text.replace(/x/g, (m) => m.toUpperCase()) };
holder.items.push({ name: holder.text, confidence: 0.5 });
return holder;
`);
  });
});

describe("convergence — placeholder resolution is linear in the placeholder graph", () => {
  // A callback wrapper shared by many call sites (a throttling helper like `limited(slots, async () => …)`):
  // its summary is the union of all callback return values, and each caller argument placeholder passes through it verbatim, so every caller argument
  // contains every caller placeholder - the placeholder graph is complete. Emission once enumerated simple paths one by one with "dedup on stack, no memoization",
  // n! on a complete graph (9 callers, 19 seconds; a user script OOMed a 4GB heap). The bounds are deliberately loose:
  // an unfixed implementation takes hours at 12 callers, so a slow machine causes no false report.
  function sharedLimiter(callers: number): string {
    let script = `interface Slots { free: number }
const slots: Slots = { free: 4 };
async function limited<T>(slots: Slots, fn: () => Promise<T>): Promise<T> {
  while (slots.free <= 0) await Promise.resolve();
  slots.free -= 1;
  try { return await fn(); } finally { slots.free += 1; }
}
const results: string[] = [];
`;
    for (let i = 0; i < callers; i += 1) {
      script += `async function step${i}(x: string): Promise<string> {
  return limited(slots, async () => (await agent("a${i}").ask<string>(\`do ${i} \${x}\`)) + x);
}
results.push(await step${i}(results.join(",")));
`;
    }
    script += `async function nested(x: string): Promise<string> {
  return limited(slots, async () => {
    let acc = x;
    acc = await limited(slots, async () => agent("n0").ask<string>(\`inner \${acc}\`));
    acc = await limited(slots, async () => agent("n1").ask<string>(\`inner \${acc}\`));
    return acc;
  });
}
results.push(await nested(results.join(",")));
return results;
`;
    return script;
  }

  it("resolves a dozen callers of one shared callback helper without enumerating paths", () => {
    const callers = 12;
    const started = Date.now();
    const { result } = analyze(sharedLimiter(callers));
    expect(Date.now() - started).toBeLessThan(10_000);
    // Speed without changing answers: the first caller answer flows through the shared helper and results into the last caller prompt,
    // and into the prompt of the inner call inside a nested closure.
    const dataEdges = (result.graph?.edges ?? []).filter((edge) => edge.kind === "data");
    expect(hasEdge(dataEdges, "ask#1", `ask#${callers}`)).toBe(true);
    expect(hasEdge(dataEdges, "ask#1", `ask#${callers + 1}`)).toBe(true);
  });
});

describe("analysis cost — shapes that once grew exponentially or as a high power", { timeout: 30_000 }, () => {
  // Bounds deliberately loose (10 seconds): these shapes took tens of seconds to hours before the fix, about one second after; a slow machine causes no false report.
  // The vitest timeout separately relaxed to 30 seconds: analysis is synchronous, and a single case drags when the full suite runs loaded; the timeout only guards a true hang.
  const BOUND_MS = 10_000;
  const dataEdges = (result: ReturnType<typeof analyzeWorkflowScript>) =>
    (result.graph?.edges ?? []).filter((edge) => edge.kind === "data");

  function timed(script: string) {
    const started = Date.now();
    const out = analyze(script);
    expect(Date.now() - started).toBeLessThan(BOUND_MS);
    return out.result;
  }

  // Method chains: each link once evaluated the receiver two to three times, k links meaning 2^k / 3^k (`.trim()` x 20 took 13 seconds).
  it("evaluates each receiver of a long method chain once", () => {
    const trim = timed(`const draft = await agent("w").ask<string>("write");
const clean = draft${".trim()".repeat(30)};
return await agent("r").ask<string>(\`review \${clean}\`);
`);
    expect(hasEdge(dataEdges(trim), "ask#1", "ask#2")).toBe(true);

    const then = timed(`const p = agent("w").ask<string>("write")${'.then((x) => x + "!")'.repeat(20)};
return await agent("r").ask<string>(\`review \${await p}\`);
`);
    expect(hasEdge(dataEdges(then), "ask#1", "ask#2")).toBe(true);

    const sets = Array.from({ length: 24 }, (_, i) => `.set("k${i}", draft)`).join("");
    const mapSet = timed(`const draft = await agent("w").ask<string>("write");
const m = new Map<string, string>();
m${sets};
return await agent("r").ask<string>(\`review \${m.get("k0")}\`);
`);
    expect(hasEdge(dataEdges(mapSet), "ask#1", "ask#2")).toBe(true);

    // A method named add walking both heap-mutation and ordinary-call paths was once 3^k.
    const builder = timed(`class Pipe {
  items: string[] = [];
  add(x: string): Pipe { this.items.push(x); return this; }
}
const draft = await agent("w").ask<string>("write");
const pipe = new Pipe()${".add(draft)".repeat(20)};
return await agent("r").ask<string>(\`review \${pipe.items.join(",")}\`);
`);
    expect(hasEdge(dataEdges(builder), "ask#1", "ask#2")).toBe(true);
  });

  // A value carrying n labels read n times: each added label once scanned the whole label set, about n^3 (n=600 took 5.7 seconds, n=800 about 13 seconds).
  it("reads a value that carries hundreds of labels hundreds of times", () => {
    const n = 800;
    let script = `const ps = [${Array.from({ length: n }, (_, i) => `agent("a${i}").ask<string>("q${i}")`).join(", ")}];\n`;
    for (let j = 0; j < n; j += 1) script += `const v${j}: string = "s" + ps.length;\n`;
    script += "return await Promise.all(ps);\n";
    const result = timed(script);
    expect(hasEdge(dataEdges(result), "ask#1", "sink")).toBe(true);
    expect(hasEdge(dataEdges(result), `ask#${n}`, "sink")).toBe(true);
  });

  // A helper shared by many phases: each step is copied into k copies, one per claiming phase, and edges are judged pairwise per copy pair for temporal feasibility.
  // Each pair once called sharesIteration, which re-filtered every region the site ever appeared in on each call (a shared helper has
  // thousands), costing copy-pairs x regions (25/25/250 took 33 seconds).
  it("projects phase copies of a helper shared by hundreds of phases", () => {
    const fanouts = 25;
    const helpers = 25;
    const calls = 250;
    let script = `const items: string[] = ["a", "b", "c"];
async function helper0(x: string): Promise<string> { return agent(\`h0-\${x}\`).ask<string>(\`do \${x}\`); }
`;
    for (let i = 1; i < helpers; i += 1) {
      script += `async function helper${i}(x: string): Promise<string> {
  const r = await helper${i - 1}(x);
  return agent(\`h${i}-\${x}\`).ask<string>(\`step ${i} \${r}\`);
}
`;
    }
    script += "const out: string[] = [];\n";
    for (let f = 0; f < fanouts; f += 1) {
      script += `phase("f${f}");\nout.push(...(await Promise.all(items.map(async (x) => helper${helpers - 1}(x + "${f}")))));\n`;
    }
    for (let m = 0; m < calls; m += 1) script += `phase("m${m}");\nout.push(await helper${m % helpers}("m${m}"));\n`;
    script += "return out;\n";
    const result = timed(script);
    expect(result.causality?.phases?.length).toBe(fanouts + calls);
    // helper0 ask is issued in every phase, so it has one copy per phase.
    const copies = (result.causality?.steps ?? []).filter((step) => step.source === "ask#1");
    expect(copies).toHaveLength(fanouts + calls);
  });

  // A chain of mutually awaiting async helpers called from many places: each await once scanned every strand opened so far,
  // walk time quadratic in trace length (80/80/800 walked 16 seconds). Only the fixpoint plus walk (interpret) is timed:
  // the control-flow projection of this shape has its own quadratic edge count (each sequential await step connects to every later step), which is the projection rule own matter.
  it("walks a long chain of awaiting helpers called from many places", () => {
    const fanouts = 80;
    const helpers = 80;
    const calls = 800;
    let script = `const items: string[] = ["a", "b", "c"];
async function helper0(x: string): Promise<string> { return agent(\`h0-\${x}\`).ask<string>(\`do \${x}\`); }
`;
    for (let i = 1; i < helpers; i += 1) {
      script += `async function helper${i}(x: string): Promise<string> {
  const r = await helper${i - 1}(x);
  return agent(\`h${i}-\${x}\`).ask<string>(\`step ${i} \${r}\`);
}
`;
    }
    script += "const out: string[] = [];\n";
    for (let f = 0; f < fanouts; f += 1) {
      script += `out.push(...(await Promise.all(items.map(async (x) => helper${helpers - 1}(x + "${f}")))));\n`;
    }
    for (let m = 0; m < calls; m += 1) script += `out.push(await helper${m % helpers}("m${m}"));\n`;
    script += "return out;\n";
    const workflow = createWorkflowProgram(script);
    const started = Date.now();
    const core = interpret(workflow, collectSites(workflow));
    expect(Date.now() - started).toBeLessThan(BOUND_MS);
    expect(core.trace.events.length).toBeGreaterThan(calls);
  });

  // A helper called from k places, each passing a callback: `fn()` once inlined every caller callback (k^2 function bodies,
  // 40 sites 4.4 seconds, 80 sites never finishing). Now only the caller own one is inlined by the call-site binding: exactly 2k call regions.
  it("inlines one callback per call of a helper shared by hundreds of callers", () => {
    const callers = 200;
    let script = "async function limited(fn: () => Promise<string>): Promise<string> { return await fn(); }\nconst out: string[] = [];\n";
    for (let i = 0; i < callers; i += 1) {
      script += `out.push(await limited(async () => agent("c${i}").ask<string>("do ${i}")));\n`;
    }
    script += "return out;\n";
    const workflow = createWorkflowProgram(script);
    const started = Date.now();
    const core = interpret(workflow, collectSites(workflow));
    expect(Date.now() - started).toBeLessThan(BOUND_MS);
    expect(core.trace.regions.filter((region) => region.kind === "call")).toHaveLength(2 * callers);
    expect(core.trace.regions.filter((region) => region.kind === "choice")).toEqual([]);
  });

  // L layers of wrapping (each wrapping its argument into a new arrow for the next layer), n callers: once n^(L+1) function bodies
  // (8 x 3 layers, 50 seconds, 2.2 GB). Now each caller chain is 2L call regions.
  it("inlines one chain per caller through nested wrapper layers", () => {
    const callers = 8;
    const layers = 3;
    let script = "async function w1(fn: () => Promise<string>): Promise<string> { return await fn(); }\n";
    for (let l = 2; l <= layers; l += 1) {
      script += `async function w${l}(fn: () => Promise<string>): Promise<string> { return await w${l - 1}(() => fn()); }\n`;
    }
    script += "const out: string[] = [];\n";
    for (let i = 0; i < callers; i += 1) {
      script += `out.push(await w${layers}(async () => agent("c${i}").ask<string>("do ${i}")));\n`;
    }
    script += "return out;\n";
    const workflow = createWorkflowProgram(script);
    const started = Date.now();
    const core = interpret(workflow, collectSites(workflow));
    expect(Date.now() - started).toBeLessThan(BOUND_MS);
    expect(core.trace.regions.filter((region) => region.kind === "call")).toHaveLength(2 * layers * callers);
  });
});
