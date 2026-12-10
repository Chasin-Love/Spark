import type { TaskFactsContract, TaskFactTarget } from "#src/task-facts/contract.js";
/** The caller sends the intent; it must not first update the local title or set up a separate retry queue. */
export async function renameTaskExample(facts: TaskFactsContract, target: TaskFactTarget) {
  return facts.mutate(target, { type: "rename", title: "Review project" });
}
