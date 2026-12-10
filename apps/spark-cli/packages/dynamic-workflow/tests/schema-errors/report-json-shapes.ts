// Positive coverage: ordinary JSON shapes and `unknown` both pass, with not one diagnostic expected.
// This fixture exists to prevent "tightening the report check until nobody can use it" - `unknown` is
// legal any-JSON in the emitter, and a great many intermediate values in scripts are exactly unknown.
interface Finding {
  path: string;
  line: number;
  note?: string;
}

const g = agent("g");
const text = await g.ask<string>("go");
const anything: unknown = JSON.parse(text);

report({ paths: ["a.ts", "b.ts"], total: 2, clean: false, extra: null });
report(anything);
report(text);
report([1, 2, 3]);
const finding: Finding = { path: "a.ts", line: 3 };
report(finding);
