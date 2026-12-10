// context-composition (the CLI bootstrap part) public entry. Spec: apps/spark-cli/docs/design/v2/model/context-composition.md.
export { getConversationContextComposition } from "./handler.js";
export {
  ContextCompositionRevisionTracker,
  getContextCompositionTracker,
  subscribeSessionContextComposition,
} from "./tracker.js";
