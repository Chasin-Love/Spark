/**
 * The model declaration of the facade actor section (docs/dynamic-workflow/authoring.md "Choosing a model per subagent"):
 * `ModelRef` and `model()`.
 *
 * Its own module only because dts.ts sits at the max-lines limit (the same reason as dts-stream.ts); the contract is unchanged: this text
 * is **inserted mid-actor-section** by dts.ts (after `Node`, before `AgentPersona`), so it enters only `FACADE_DTS`, not
 * the snippet, and tests/facade-dts.test.ts pins the spliced result by sha256. The text starts with a declaration and ends with a newline; the blank lines before and after
 * come from the actor section itself.
 */
export const FACADE_MODEL_DECLARATIONS = String.raw`/** A model declared with model(). */
declare class ModelRef { private constructor(); private readonly modelRef: never }

/**
 * Declare a model subagents may run on: "modelId" or "providerId/modelId", optional "$level".
 * String literal only (checked at launch); choose among ModelRefs at run time.
 */
declare function model(id: string): ModelRef;
`;
