import { createContext } from "react";

/** The menu holds the switch intent; the input box only projects whether the current draft may be submitted, and does not keep a second copy of the draft. */
export const ComposerSubmissionPendingContext = createContext<((pending: boolean) => void) | null>(
  null,
);
