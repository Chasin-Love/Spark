// Replay export barrel.
//
// The downstream browser-side replay page must assemble the run detail page on **static data**: the board (WorkflowRunGraphSection), the read-only
// SessionPane, the header bar of the collapsed section, and the Providers and data-layer seams they need. These components are
// otherwise used only inside the package by App and are not exported from index; they are collected and exposed here in one place, without changing any component behavior.
//
// Discipline: only re-export, and define nothing.
//
// The run side panel's Results / event log /
// Script, three sections, have been withdrawn from the product, the three corresponding components were deleted with them, and their entries here are removed too. The pure
// formatter `workflowRunEventLines` and its set of i18n keys are **kept**: it is not the withdrawn UI block,
// but the display rule of journal events, which the browser-side replay still uses on static data.
export { SessionPane, type SessionPaneProps } from "./v4/SessionPane.js";
export {
  V4ConversationContext,
  type V4ConversationContextValue,
} from "./v4/V4ConversationContext.js";
export { SessionDataLayer, type SessionLease } from "./v4/sessionDataLayer.js";
export type { ConversationTransport, ConversationAttachmentReadParams } from "./v4/transport.js";
export { WorkflowRunPhaseList } from "./app-shell/WorkflowRunPhaseList.js";
export { WorkflowRunSectionToggle } from "./app-shell/WorkflowRunSectionToggle.js";
export {
  workflowRunEventLines,
  workflowRunResultView,
  type WorkflowActorInstance,
  type WorkflowRunEventItem,
  type WorkflowRunEventLine,
} from "./app-shell/workflowRunPanel.js";
export { WorkflowTimeline } from "./components/workflow-timeline/WorkflowTimeline.js";
export { buildWorkflowTimeline } from "./components/workflow-timeline/timeline-model.js";
export type { WorkflowCausalityGraphData } from "./components/workflow-graph/types.js";
export { workflowRunOverlay } from "./components/workflow-graph/run-status.js";
export { TooltipProvider } from "./components/ui/tooltip.js";
export { ServiceProvider } from "./hooks/useServices.js";
export { PlatformProvider } from "./hooks/usePlatform.js";
export { StoreProvider, useSparkStore } from "./store/StoreProvider.js";
export { TabStoreProvider } from "./store/TabStoreProvider.js";
export { DiffsWorkerPoolProvider } from "./root/DiffsWorkerPoolProvider.js";
export { SparkIntlProvider, useSparkIntl } from "./i18n/IntlProvider.js";
export { Button } from "./components/ui/button.js";
export { cn } from "./components/lib/utils.js";
