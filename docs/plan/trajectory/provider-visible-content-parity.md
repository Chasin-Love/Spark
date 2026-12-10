# Provider-visible content assembly

## Scope

This round adjusts the existing Spark model-visible surfaces: the long communication in the first-turn non-tool-search trajectory, the shared act-don't-rederive, the target branch's autonomy appendix, the Harness MCS note, and one research/exploration sentence in EnterPlanMode; it also pins the exact copy and separators of request-level user context and the text attachment reminder. Agent provider content is out of scope.

## Assembly constraints

- Never modify Spark's original prompt characters; the originals live in `default`.
- New content lives in `additional`, loaded directly today, with no model or provider branching.
- communication sits before action caution.
- communication, action caution and the stable `# Harness` are independent of the output style's `keepCodingInstructions`; the target assembly uses that field only to control the standalone doing-tasks coding instructions. Spark currently has no such standalone section, so `keepCodingInstructions: false` must not cut any `# Harness` content.
- The active output style assembles strictly as `# Output Style: <name>\n<prompt>`, with no blank line inserted between the title and the body.
- After context management, assemble act-don't-rederive and the four-paragraph autonomy appendix in order; git context (when present) keeps following them.
- EnterPlanMode's input schema stays a strict empty object; only the research/exploration sentence changes to `use the Agent tool instead`.
- The request-level user context's final `IMPORTANT:` paragraph keeps its six leading spaces.
- Synthetic Read reminder bodies of the same text attachment join with a single newline; different attachments in the same MCS turn still join with a double newline; live and resume follow the same assembly rules.

## Exact-word baseline

- communication uses the long copy, internally reusing the original code-style single sentence, the original sentence appearing exactly once.
- act-don't-rederive is 277 characters, with no trailing period.
- autonomy appendix is 1354 characters, four paragraphs.
- Harness uses the mid-conversation system turn copy, no longer describing tag injection in messages/tool results.
- Text attachments truncated at the default cap explicitly say `first 2000 lines`, with a hint to keep reading the file as needed.

## Non-goals

- Never adjust beta, product-specific content, deferred tools, the Agent provider catalog or the system block merge approach.
- No extra dynamic sections, no runtime switches or fallbacks.

## Acceptance

The trajectory tool's inputs are limited to its own fixtures, recorded JSONL and model-io; outputs derive from those inputs, never copying an external product's reference requests. Protocol format conversion keeps the real provider fields.

- Unit tests verify the exact words, single occurrence and relative order.
- Unit tests cover the active output style with `keepCodingInstructions: false`, confirming the stable `# Harness`, communication and action caution all remain.
- Unit tests verify exactly one newline between the output-style title and body.
- Runtime tests verify the first turn's final provider-visible request, not only intermediate sections.
- Attachment and resume tests verify same-attachment single newline, different-attachment double newline, the truncation copy and post-resume consistency.
- `prompt-trajectory` runs the full runtime/proxy/derive chain with a mock provider, covering MCS, memory, request-level context and attachments; after generating the trajectory, validate it against this section's scope and the exact-word baseline.
