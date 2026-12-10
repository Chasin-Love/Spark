import { useState } from "react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useSparkIntl } from "@/i18n/IntlProvider.js";

/**
 * Engine-appended text in a user message.
 *
 * Each ask a dwf subagent receives = the instruction body written by the script + an epilogue appended by the driver (result criteria, the JSON Schema of `submit_result`),
 * and a nudge turn is entirely engine text. What a reader opening the subagent transcript wants to see is "what the script told it to
 * do", and the epilogue is verbatim repeated technical boilerplate -- so it is folded into a disclosure collapsed by default, but **not erased**: when debugging one must be able to check
 * exactly what the subagent was told. The boundary is marked by the engine on the row's `epilogueStart`, and here only the split and the folding are done.
 */

/** Split the row into body and epilogue. Out of bounds or absent -> no epilogue: better to show too much than to eat the body. */
export function splitUserInputEpilogue(
  text: string,
  epilogueStart: number | undefined,
): { body: string; epilogue?: string } {
  if (epilogueStart === undefined || epilogueStart < 0 || epilogueStart > text.length) {
    return { body: text };
  }
  return { body: text.slice(0, epilogueStart), epilogue: text.slice(epilogueStart) };
}

/**
 * Remove the blank lines and the `---` divider at the start of the epilogue: in the original text that bar is the marker "the body ends here", and the disclosure itself
 * already expresses that boundary, so drawing another one is noise. The second `---` between paragraphs (between the quality epilogue and the schema epilogue) is kept.
 */
function trimEpilogueLead(text: string): string {
  return text.replace(/^\s*(?:---[ \t]*\n)?/u, "").trimEnd();
}

export function ConversationUserInputEpilogue({ text }: { text: string }) {
  const { intl } = useSparkIntl();
  const [open, setOpen] = useState(false);
  const label = intl.formatMessage({ id: "chat.userInput.epilogue.label" });
  return (
    <div data-v4-user-input-epilogue="true" className="flex min-w-0 flex-col gap-1">
      <button
        aria-expanded={open}
        className="flex items-center gap-1 self-start rounded-md text-ui-xs text-foreground-subtlest transition-colors hover:text-foreground"
        onClick={() => setOpen((current) => !current)}
        type="button"
      >
        {open ? (
          <ChevronDownIcon aria-hidden="true" className="size-3 shrink-0" />
        ) : (
          <ChevronRightIcon aria-hidden="true" className="size-3 shrink-0" />
        )}
        {label}
      </button>
      {open ? (
        // The epilogue contains an indented JSON Schema, laid out as monospace preformatted text; secondary color -- it is reference material, not the message body.
        <pre
          className="max-h-60 overflow-auto whitespace-pre-wrap break-words font-mono text-ui-sm text-foreground-subtle"
          data-v4-user-input-epilogue-body="true"
        >
          {trimEpilogueLead(text)}
        </pre>
      ) : null}
    </div>
  );
}
