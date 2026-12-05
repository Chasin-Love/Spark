import type {
  WorkflowRunSaveController,
  WorkflowRunSaveSubmit,
} from "@/project-workflow/contract.js";
/** Whether saving succeeded is returned by the Agent, and the caller must not mark the card as saved early. */
export function saveCompletedRun(
  controller: Pick<WorkflowRunSaveController, "save">,
  input: WorkflowRunSaveSubmit,
) {
  return controller.save(input);
}
