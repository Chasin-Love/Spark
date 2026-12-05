import { localTtftContextSchema } from "./contract.js";

/** The validation entry accepts only the correlation ID and the local exit choice, and carries no business content. */
export function validateLocalObservation(value: unknown) {
  return localTtftContextSchema.safeParse(value);
}
