// Handoff graph: asks inside a fan-out carry a self-loop (the wrapper object of `Promise.all(map(async ...))` makes them bookkeep
// serially); expanded into member cards they must **not** turn into pairwise back edges between members - there is no handoff inside a family.
interface Finding { id: string; title: string; }
interface ResearchResult { findings: Finding[]; }
interface Report { markdown: string; }

const ANGLES = [
  { key: "history", name: "research-history", brief: "history" },
  { key: "frontier", name: "research-frontier", brief: "frontier" },
  { key: "safety", name: "research-safety", brief: "safety" },
  { key: "critique", name: "research-critique", brief: "critique" },
];

phase("并行调研");
const wrapped = await Promise.all(
  ANGLES.map(async (a) => ({
    key: a.key,
    result: await agent(a.name, { system: "researcher" }).ask<ResearchResult>(`调研 ${a.brief}`),
  })),
);
const corpus = wrapped.map((w) => `${w.key}: ${JSON.stringify(w.result.findings)}`).join("\n");

phase("撰写终稿");
const out = await agent("writer", { system: "writer" }).ask<Report>(`合成 ${corpus}`);
return out.markdown;
