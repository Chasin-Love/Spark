// report is a site but a **node in neither graph**: it emits progress, not order; nothing can wait on it,
// so there is nothing an edge could represent ("Sites" in docs/analysis.md: report has a site
// yet is neither a node nor a step).
//
// This fixture's snapshot is the executable form of that exclusion rule: no report call below should leave
// any node or edge in .txt / .actor.txt / .causality.txt, and its argument must not count as a sink
// (`plan` flowing into report produces no data edge; only the one flowing into reviewer.ask counts).
interface Plan {
  steps: string[];
}

const planner = agent("planner");
const reviewer = agent("reviewer");

const plan = await planner.ask<Plan>("draft a plan");
report({ phase: "planned", steps: plan.steps.length });

const reviews: string[] = [];
for (const step of plan.steps) {
  const verdict = await reviewer.ask<string>(step);
  report({ phase: "reviewed", step, verdict });
  reviews.push(verdict);
}

report({ phase: "done", total: reviews.length });
return reviews;
