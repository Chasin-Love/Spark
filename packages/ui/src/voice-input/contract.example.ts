/**
 * Standard usage of voice-input: the Composer calls the hook once and puts the button to the left of the send key;
 * when the user edits the input box (onUserInputStart) call settle; before sending await settle, get the final text, and then read the draft.
 */
import type { ComposerVoiceInput } from "./contract.js";

export function exampleComposerHooks(voiceInput: ComposerVoiceInput) {
  return {
    onUserInputStart: () => void voiceInput.settle("user-input"),
    // Wait only when there is a voice input in progress; after waiting, verify the send target has not changed.
    beforeSubmit: () => voiceInput.settle("submit"),
  };
}
