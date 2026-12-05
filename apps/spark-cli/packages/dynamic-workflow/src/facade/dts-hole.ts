/**
 * The facade hole section (docs/dynamic-workflow/authoring.md "Holes: `hole<T>()`"): typed holes.
 *
 * Its own module only because dts.ts sits at the max-lines limit (prose inside a template literal counts as code lines); the contract is unchanged:
 * this section is spliced by dts.ts into `FACADE_DTS` - **only into the full facade, not the snippet facade** (a snippet has no run,
 * and hence nothing that could wait for the main agent to fill). tests/facade-dts.test.ts pins the spliced result by sha256. The section starts and ends with a single
 * newline, same rule as the other sections.
 */

/**
 * The hole primitive: `hole<T>(name, prompt?, body?)`. Three overloads for three spellings - an open hole (name + optional
 * prompt), a filled hole (name + function body), and both. At runtime it is one Boundary A call
 * (`__host.hole`), and the site id is the name key `hole#<hash>` (analysis/hole-id.ts); the function body evaluates **in place** inside the cell, see execution-engine.md
 * "The vm cell". The compile-time rules all live in 9012 (analysis/hole-sites.ts).
 */
export const FACADE_HOLE_SEGMENT = String.raw`
/**
 * A typed gap: code you write later, once an earlier step's findings are in. When the run
 * reaches an unfilled hole, that branch waits while you write the body (FillWorkflowHole);
 * the rest of the run keeps going. prompt is the message you will receive, so interpolate
 * the values the decision needs. The body runs in the hole's place, sees the bindings
 * declared before it, and returns the hole's value. The filled form passes the body last.
 */
declare function hole<T>(name: string, prompt?: string): Promise<T>;
declare function hole<T>(name: string, body: () => Promise<T>): Promise<T>;
declare function hole<T>(name: string, prompt: string, body: () => Promise<T>): Promise<T>;
`;
