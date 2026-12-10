# Windows-path markdown link escape recovery design

Date: 2026-08-18
Status: design → implementation
Impact surface: `packages/ui/src/lib/windowsFileLinkEscapeRemarkPlugin.ts` (new),
`packages/ui/src/components/ai-elements/message.tsx` (mount the remark plugin).
The file-open chain is unchanged, the rehype rewrite is unchanged, the citation plugin is unchanged.

## Background

In the same "screenshot failure" scene log, besides the Helper DPI gateway interception (already fixed on the producer side),
there is a second user-visible failure: the model took a screenshot through the PowerShell fallback and it landed on disk

```text
C:\Users\dev\.spark\workspace\default\screenshot.png   518252 bytes
```

But the preview in the conversation area does not open; `file.stat` / `file.readMediaPreview` report ENOENT.
What was actually requested is

```text
C:/Users/dev.forge/workspace/default/screenshot.png
```

`\.spark` became `.spark` - one backslash short.

## Root cause

CommonMark specifies that backslash escapes in link destinations **only work on ASCII punctuation**: in `\X`, when X is punctuation
it produces X itself, otherwise the backslash is kept as-is. Windows paths happen to span both kinds:

```text
source   [screenshot.png](C:\Users\dev\.spark\workspace\default\screenshot.png)
                          ↑U    ↑z   ↑.      ↑w        ↑d       ↑s
                          keep    keep   eaten    keep        keep       keep
mdast  url = C:\Users\dev.forge\workspace\default\screenshot.png
```

Live testing (`remark-parse`) confirms: only the `\.` spot collapses; all other backslashes survive.

The loss happens at the **mdast parsing stage**. The existing `rewriteLocalFileMarkdownTargetsRehypePlugin`
runs at the rehype stage; the `node.properties.href` it receives is already the post-loss string, and replacing
`\` with `/` just rewrites the wrong path in another form, with no way to restore it.

This is a **design-level stage mismatch**, not an implementation bug of that rehype plugin: no rehype plugin can
see the original destination text. The fix must move earlier to the remark stage, where `node.position`
still points into the VFile original text.

## Goals

1. For Windows absolute paths (drive-letter and UNC) links/images in model output, `node.url` is restored to the original spelling.
2. The restoration must be **verifiable**: only when "the original text unescaped by CommonMark rules equals `node.url` exactly"
   is it replaced; otherwise keep as-is. Rather not fix than fix wrong.
3. Non-Windows paths unaffected, `http(s)` unaffected, relative paths and citations unaffected.

## Non-goals

- No model-side output change (making the model escape backslashes itself is uncontrollable, and historical messages are already persisted).
- No change to the rehype-stage chain; it keeps working as usual for already-correct URLs.
- The `<...>` angle-bracket form and links with titles are not handled: neither appears in this scenario,
  and both are uniformly treated as "do not restore", keeping fail closed.

## Design

### Stage

```text
markdown source text
    │
    ├─ remark-parse ──────────► mdast(destination already unescaped here, position info still present)
    │
    ├─ ✦ windowsFileLinkEscapeRemarkPlugin  ← new, restores node.url here
    │
    ├─ other remark plugins (GFM / citation)
    │
    ├─ mdast → hast
    │
    ├─ rewriteLocalFileMarkdownTargetsRehypePlugin(existing, normalizes to /C:/… for the safety layer to allow)
    │
    └─ rehype-harden → render
```

### Restoration algorithm

For each `link` / `image` / `definition` node:

1. Gate: `node.url` must look like `X:\…` / `X:/…` (drive letter) or start with a single `\` (UNC).
   Everything else is skipped; ordinary URLs do not enter this plugin's rewrite surface.

   UNC requires only a **single** leading backslash: in the source, the `\\` in `\\host` is itself a punctuation escape,
   and after parsing only one backslash remains (live-tested `[log](\\build01\share\.logs\run.txt)` →
   `\build01\share.logs\run.txt`). Requiring two would miss all the UNCs that really need restoration.
2. Skip when `node.title` is non-empty (title syntax is not parsed).
3. Use `node.position`'s start/end offsets to cut the whole segment from the VFile original text, taking the
   destination by node shape:
   - `link` / `image`: `[label](dest)` / `![alt](dest)`, must end with `)`; take the segment after the last
     `](` and before the closing `)`. Windows paths contain no `](`, so inside the gate "taking the last
     one" is safe, and square brackets inside label/alt do not lead the slice astray either.
   - `definition`: `[ref]: dest`, take the segment after `]:`. The URL of a reference-style link is provided by the definition,
     and the same loss holds on this path as well.
4. The angle-bracket form (`<…>`) is skipped.
5. **Verify**: only when `unescapeCommonMarkPunctuation(raw) === node.url` is the slice considered correct
   and the restoration unambiguous; then `node.url = raw`; otherwise keep unchanged.

The unescape rules match CommonMark:

```text
\ followed by ASCII punctuation（! " # $ % & ' ( ) * + , - . / : ; < = > ? @ [ \ ] ^ _ ` { | } ~)
  → drop the backslash
otherwise → keep as-is
```

Step 5 is the safety valve of the whole design: a wrongly-cut slice, entity references in the original (`&amp;`),
or any syntax we did not anticipate all make the equation fail, giving up restoration instead of writing a wrong path.

### Mounting

In `message.tsx`, `messageRemarkPlugins` is currently only explicitly provided when
`renderForgeFileCitations && workspacePath`, otherwise `undefined` is passed
(the Streamdown default). This plugin must take effect **unconditionally**, so change it to always explicitly provide
`defaultRemarkPlugins + windowsFileLinkEscapeRemarkPlugin`, with the citation plugin still appended per the original
condition. Explicitly passing the default plugins is an existing convention (see the existing comment there: without the default plugins, tables degrade).

## Impact and risks

- **Multi-platform**: the gate only recognizes drive-letter/UNC shapes; models on macOS/Linux do not produce such URLs,
  and the plugin is just one regex check for them.
- **Performance**: the original text is sliced only when the gate hits; the hit rate in normal sessions is extremely low.
- **Collateral damage**: covered by the step-5 equation verification; give up when it does not hold.
- **Historical messages**: restoration happens at render time; re-rendering historical messages takes effect, no data migration needed.

## Acceptance

1. New unit tests cover: `\.spark` restoration, image nodes, UNC leading-backslash collapse, reference-style definition,
   untouched when no restoration is needed, non-Windows URLs untouched, titled links skipped, angle brackets skipped,
   original value kept when verification fails (entity reference).
2. `pnpm exec vitest run packages/ui/test/windowsFileLinkEscapeRemarkPlugin.test.ts` passes,
   and the 11 existing test files message.tsx depends on are all green.
3. End to end: the `[x](C:\Users\dev\.spark\...\screenshot.png)` preview in a conversation opens.
