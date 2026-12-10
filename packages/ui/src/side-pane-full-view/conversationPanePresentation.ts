// The display form of the conversation pane (spec: docs/ui/side-pane-full-view.md).
// When the Side Pane full view lays out the same SessionPane instance as a floating window, the shell host provides floating;
// Other places (normal view, the auxiliary conversation in a sidebar tab) read the default docked, with behavior unchanged.
import { createContext, useContext } from "react";
import type { ConversationPanePresentationValue } from "@/side-pane-full-view/contract.js";

const noop = () => {};

const DOCKED_PRESENTATION: ConversationPanePresentationValue = {
  presentation: "docked",
  reportFloatingStatus: noop,
  reportComposerDockHeight: noop,
};

export const ConversationPanePresentationContext =
  createContext<ConversationPanePresentationValue>(DOCKED_PRESENTATION);

export function useConversationPanePresentation(): ConversationPanePresentationValue {
  return useContext(ConversationPanePresentationContext);
}
