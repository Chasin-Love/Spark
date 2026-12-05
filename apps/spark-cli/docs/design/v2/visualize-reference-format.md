# Visualize reply reference format

## Output convention

When the Visualize skill requires creating or updating a view, the final reply of this round outputs on a line of its own
`::visualize` plus a JSON object, using the absolute path in the session output directory provided by the execution side:

```text
::visualize{"path":"/absolute/session-dir/demo.html"}
::visualize{"path":"/absolute/session-dir/demo.html","mode":"wide"}
```

- Keep the two ASCII colons; do not generate a Unicode private-use-area marker, and do not shorten to a bare `visualize`.
- The JSON contains only `path`, an optional `title` and an optional `mode: "wide"`.
- The reference in the actual reply has no backticks, is not put in a code block, and is not put in a progress message.
- The file name, HTML fragment, output directory and completion state requirements follow the existing Gen UI contract.

## Reason and compatibility

The model may omit or misspell the Unicode private-use-area delimiter, making the output unrecognizable as an interactive view reference.
New replies uniformly use a visible ASCII directive prefix, to avoid generating references that depend on an invisible delimiter.

The parser continues to accept existing Unicode JSON references and the `::visualize{path="..."}` parameter format,
does not migrate history messages, and does not relax the path, parameter, code-area exclusion or message completion gates.
This change only adjusts the skill's output guidance; the existing support scope of desktop, remote workspace, Web/phone is unchanged.

## Verification

- Extract the ordinary and wide mode examples from the skill, replace the placeholder path and hand them to the existing reference parser, to confirm a generated UI reference.
- Run `packages/ui/src/gen-ui/domain/references.test.ts`, covering JSON, the history format,
  the streaming completion gate, code examples and illegal parameters.
- Check that the skill no longer contains the Unicode private-use-area delimiter or guidance asking new replies to use Unicode.
