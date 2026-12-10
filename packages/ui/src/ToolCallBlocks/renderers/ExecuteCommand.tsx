import { useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";

export function ExecuteCommand({ command }: { command: string | undefined }) {
  const { intl } = useSparkIntl();
  const id = useId();
  const content = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);

  useLayoutEffect(() => {
    const element = content.current;
    if (!element || expanded) return;
    // The original command area had only a height cap and truncation, with no entry to read the full content; measure by actual line wrapping, compatible with narrow screens and font-size changes.
    const measure = () => setOverflowing(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [command, expanded]);

  return (
    <div className="min-w-0 flex-1 grid grid-cols-[1ch_minmax(0,1fr)] gap-x-2 gap-y-1 font-mono">
      <div
        id={id}
        ref={content}
        data-testid="execute-command"
        tabIndex={expanded ? 0 : undefined}
        // The original scrollbar was constrained by the card's 16px right padding; extend 12px to the right and add back the body padding, so the scrollbar sits 4px from the inner edge.
        className={`col-span-2 -mr-3 pr-3 min-w-0 leading-5 ${expanded ? "max-h-[10lh] overflow-y-auto" : "max-h-[3lh] overflow-hidden"}`}
      >
        {/* The start marker used to sit outside the scroll container and still showed when scrolled to the middle of a command; it now shares the viewport with the body, keeping the first-line semantics. */}
        <div className="flex items-start gap-2">
          <span data-testid="execute-command-prompt" className="shrink-0 text-foreground-subtle">
            $
          </span>
          <pre className="min-w-0 flex-1 whitespace-pre-wrap break-words">{command}</pre>
        </div>
      </div>
      {overflowing || expanded ? (
        <Button
          data-command-preview-toggle
          type="button"
          variant="link"
          size="default"
          // Remove the base button's horizontal padding and border space, so the text aligns directly with the command body.
          className="col-start-2 justify-self-start border-0 px-0 font-sans text-ui-sm font-normal text-foreground-subtle focus-visible:underline"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => {
            if (content.current) content.current.scrollTop = 0;
            setExpanded(!expanded);
            logger.debug("Execute command preview toggled", { expanded: !expanded });
          }}
        >
          {intl.formatMessage({
            id: expanded
              ? "chat.toolCall.execute.collapseCommand"
              : "chat.toolCall.execute.expandCommand",
          })}
          <ChevronDownIcon
            aria-hidden="true"
            className={`size-3 ${expanded ? "rotate-180" : ""}`}
          />
        </Button>
      ) : null}
    </div>
  );
}
