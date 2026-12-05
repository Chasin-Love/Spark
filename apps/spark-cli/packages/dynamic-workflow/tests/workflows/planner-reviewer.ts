// Test corpus, **not** an author example: the static name in `findings.findings.map((f) => agent("judge")...)` at the end is
// **deliberately left in place** - do not "fix" it. This script hits DuplicateActorName at runtime and takes a
// 9006 at compile time (docs/execution-engine.md "Amend-resume"), so it is not committable -
// and that shape is exactly what the corpus wants: this file and tests/graphs/planner-reviewer.ts are two copies of one source;
// the latter's graph snapshots (tests/graphs/expected/planner-reviewer*.txt) pin everything the analyzer produces for "named
// actors inside a fan-out" (`ActorNode.family`, actor labels, the causality graph). Changing it to
// `` agent(`judge-${f.testId}`) `` would move both copies onto the **other** code path of `ActorSite.namePattern`,
// effectively deleting this coverage; the corpus exemption for 9006 lives in tests/helpers/analysis-corpus.ts.
// (The comment is added only on this copy: the graphs copy's snapshots record line numbers, so one added comment line is one false diff.)
// The author example to copy from lives in packages/bundled-skills/skills/dynamic-workflows/.
interface Flaky {
  findings: {
    testId: string;
    /** 0-1, how confident the scan is */
    confidence: number;
  }[];
}

interface Review {
  approved: boolean;
  feedback: string;
}

const findings = await agent("scanner").ask<Flaky>("Find flaky tests");
log(`found ${findings.findings.length} findings`);

const planner = agent("planner", "You plan fixes...");
const reviewer = agent("reviewer", { system: "You critique plans..." });

let feedback = "none";
for (let round = 0; round < 5; round++) {
  const plan = await planner.ask<string>(`Plan fixes. Feedback: ${feedback}`);
  const review = await reviewer.ask<Review>(`Critique: ${plan}`);
  if (review.approved) return plan;
  feedback = review.feedback;
}

const verdicts = await Promise.all(
  findings.findings.map((f) => agent("judge").ask<Review>(`Judge: ${f.testId}`)),
);
return verdicts.filter((v) => v.approved).length;
