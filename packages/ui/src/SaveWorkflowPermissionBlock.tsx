import { ChevronRightIcon, Save } from "lucide-react";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { SparkPermissionRequest } from "@spark/shared";
import { CodeBlock } from "@/components/ai-elements/code-block.js";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.js";
import { cn } from "@/components/lib/utils.js";
import { formatWorkflowArgValue } from "@/ToolCallBlocks/renderers/createWorkflowInput.js";
import {
  readSaveWorkflowInput,
  SaveWorkflowOverwriteBadge,
  type WorkflowArgDeclaration,
} from "@/ToolCallBlocks/renderers/save-workflow.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";

const NO_VALUE_PLACEHOLDER = "—";
// The row count shown when the args table collapses: 8 rows still keep the script switch on the first screen of a laptop-height window.
const ARGS_PREVIEW_ROWS = 8;
// The same text-button style as the confirmation window's script switch: the "expand" switches in one window look alike.
const DISCLOSURE_BUTTON_CLASS =
  "flex min-w-0 items-center gap-1 self-start rounded-md py-0.5 text-left text-ui-xs font-medium text-foreground-subtlest transition-colors hover:text-foreground-subtle";

/**
 * Model-written long text: at most 4 lines when collapsed. The switch appears only when the text is **really** truncated - guessing by character or line count
 * yields empty switches that reveal nothing once the window widens, so scrollHeight is measured instead of guessed.
 */
function ClampedText({ text }: { text: string }) {
  const { intl } = useSparkIntl();
  const textRef = useRef<HTMLSpanElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);

  useLayoutEffect(() => {
    const element = textRef.current;
    // The expanded state cannot measure "would it truncate when collapsed"; keep the collapsed-state conclusion, so the switch can stay on "Collapse".
    if (!element || expanded) return;
    const measure = () => setClipped(element.scrollHeight > element.clientHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, expanded]);

  return (
    <span className="flex min-w-0 flex-col items-start gap-0.5">
      <span
        ref={textRef}
        className={cn(
          "min-w-0 max-w-full whitespace-pre-wrap break-words text-ui-sm text-foreground-subtle",
          !expanded && "line-clamp-4",
        )}
      >
        {text}
      </span>
      {clipped ? (
        <button
          type="button"
          aria-expanded={expanded}
          className={DISCLOSURE_BUTTON_CLASS}
          data-workflow-save-clamp-toggle="true"
          onClick={() => setExpanded((value) => !value)}
        >
          {intl.formatMessage({
            id: expanded
              ? "chat.permission.workflow.save.showLess"
              : "chat.permission.workflow.save.showMore",
          })}
        </button>
      ) : null}
    </span>
  );
}

function MetadataRow({
  label,
  value,
  mono,
  clamp,
}: {
  label: string;
  value: string;
  mono?: boolean;
  clamp?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:items-baseline sm:gap-2">
      <span className="shrink-0 text-ui-sm text-foreground-subtlest">{label}</span>
      {clamp === true ? (
        <ClampedText text={value} />
      ) : (
        <span
          className={cn(
            "min-w-0 whitespace-pre-wrap break-words text-ui-sm text-foreground-subtle",
            mono === true && "font-mono [overflow-wrap:anywhere]",
          )}
        >
          {value}
        </span>
      )}
    </div>
  );
}

/**
 * The args declaration table. Columns are name / type / required / default, with the description on its own row spanning columns - five columns at the permission window's width
 * would squeeze the description into a column of fragments, and DESIGN.md explicitly forbids layouts "that survive only by tight truncation" and requires
 * the layout to withstand i18n expansion. Required uses text, not a checkmark: semantics never ride on an icon alone.
 *
 * Sticky header: pinned to the top of the confirmation window's only scroll area, with rows scrolling under it (the table itself does not scroll). On tall screens the scroll area
 * has p-3, and -top-3 offsets it: sticky positioning references the padding inner edge, and top-0 would leave 12px above the header for rows to show through; on short screens,
 * what scrolls is the padding-less whole window, where top-0 sits flush at the top edge. border-separate
 * lets the header's bottom border pin along with the th - under border-collapse the border belongs to the table and would scroll away with rows. Name and default wrap
 * anywhere, so the table is never pushed into horizontal scroll by one long value; the type column deliberately does not wrap - anywhere would drop the column's min width
 * to one character, and auto table layout would then squeeze "string" onto two lines.
 */
function WorkflowArgsTable({ args }: { args: readonly WorkflowArgDeclaration[] }) {
  const { intl } = useSparkIntl();

  const headers = [
    intl.formatMessage({ id: "chat.permission.workflow.save.args.name" }),
    intl.formatMessage({ id: "chat.permission.workflow.save.args.type" }),
    intl.formatMessage({ id: "chat.permission.workflow.save.args.required" }),
    intl.formatMessage({ id: "chat.permission.workflow.save.args.default" }),
  ];
  const requiredLabel = intl.formatMessage({
    id: "chat.permission.workflow.save.args.requiredYes",
  });
  const optionalLabel = intl.formatMessage({
    id: "chat.permission.workflow.save.args.requiredNo",
  });

  return (
    <table
      className="w-full border-separate border-spacing-0 text-left"
      data-workflow-save-args="true"
    >
      <thead>
        <tr>
          {headers.map((header) => (
            <th
              key={header}
              scope="col"
              className="sticky top-0 border-b border-border bg-popover pb-1 pr-3 text-ui-xs font-medium text-foreground-subtlest [@media(min-height:36rem)]:-top-3"
            >
              {header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {args.map((arg) => (
          <Fragment key={arg.name}>
            <tr data-workflow-save-arg={arg.name}>
              <td className="pr-3 pt-1.5 align-top font-mono text-ui-sm text-foreground-subtle [overflow-wrap:anywhere]">
                {arg.name}
              </td>
              <td className="pr-3 pt-1.5 align-top font-mono text-ui-sm text-foreground-subtlest">
                {arg.type ?? NO_VALUE_PLACEHOLDER}
              </td>
              <td className="pr-3 pt-1.5 align-top text-ui-sm text-foreground-subtlest">
                {arg.required ? requiredLabel : optionalLabel}
              </td>
              <td className="pt-1.5 align-top font-mono text-ui-sm text-foreground-subtlest [overflow-wrap:anywhere]">
                {arg.hasDefault ? formatWorkflowArgValue(arg.defaultValue) : NO_VALUE_PLACEHOLDER}
              </td>
            </tr>
            {arg.description === undefined ? null : (
              <tr>
                <td
                  colSpan={headers.length}
                  className="whitespace-pre-wrap break-words pb-1 pt-0.5 text-ui-sm text-foreground-subtlest"
                >
                  {arg.description}
                </td>
              </tr>
            )}
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}

/**
 * SaveWorkflow's save confirmation block.
 *
 * This gate has **no display payload** (the spec explicitly adds no `save_workflow` display kind in v1): the input args are
 * the entire content, so every item in the block reads from the normalized input. Script collapsing reuses the run confirmation window's same idiom and same copy
 * - the same script must be named the same in both windows.
 *
 * Deliberately **no** Refine: Refine's semantics is "reject this run and tell the model how to change the workflow",
 * while a save is one disk write, and the way to change it is the model re-calling with another set of metadata - no third option needed.
 *
 * Long content (docs/dynamic-workflow/launch.md "`SaveWorkflow`", step 4): description, args and script are all model-written,
 * with no length cap. The whole block sits in PermissionDialog's only scroll area, with **no scroll container left inside the block**.
 * Bugfix: the previous version height-capped the metadata box, args table and script each with their own scroll, plus an outer scrolling section, so one wheel gesture was first eaten
 * by the inner box under the pointer, handed to the outer layer at its end, and the inner boxes were taller than the outer viewport - a mess to read. Now long parts shorten
 * by collapsing (4 lines of description, 8 rows of args, script collapsed by default), and expanding only makes the same scroll area longer.
 */
export function SaveWorkflowPermissionBlock({ request }: { request: SparkPermissionRequest }) {
  const { intl } = useSparkIntl();

  const input = readSaveWorkflowInput(request.raw);
  const [scriptOpen, setScriptOpen] = useState(false);
  const [allArgsShown, setAllArgsShown] = useState(false);

  // PermissionDialog reuses component instances across requests, so a new request must return to the default collapsed state,
  // or the last expansion would leak into the next save confirmation. Both long texts' collapsed state lives in ClampedText,
  // reset together by a key carrying the requestId.
  useEffect(() => {
    setScriptOpen(false);
    setAllArgsShown(false);
  }, [request.requestId]);

  // Overwrite and create are two **different questions**, not one sentence plus a marker: the user must know from the first line
  // whether this operation will replace something already there.
  const title = intl.formatMessage({
    id: input.overwrite
      ? "chat.permission.workflow.save.overwriteTitle"
      : "chat.permission.workflow.save.title",
  });
  const fallbackName = intl.formatMessage({ id: "chat.toolCall.workflow.fallbackName" });
  const overwriteLabel = intl.formatMessage({ id: "chat.toolCall.workflow.save.overwrite" });
  const overwriteHint = intl.formatMessage({ id: "chat.permission.workflow.save.overwriteHint" });
  const scriptToggleLabel = intl.formatMessage({
    id: scriptOpen ? "chat.permission.workflow.hideScript" : "chat.permission.workflow.showScript",
  });

  return (
    <div className="space-y-3" data-save-workflow-permission-block="true">
      <p className="text-ui-base font-medium leading-5 text-foreground">{title}</p>

      <div className="flex min-w-0 items-center gap-2">
        <Save className="size-4 shrink-0 text-foreground-subtle" />
        <span className="min-w-0 truncate font-mono text-ui-base text-foreground-subtle">
          {input.name ?? fallbackName}
        </span>
        {input.overwrite ? <SaveWorkflowOverwriteBadge label={overwriteLabel} /> : null}
      </div>

      {input.overwrite ? (
        <p
          className="rounded-lg border border-warning/40 bg-warning/10 px-2.5 py-2 text-ui-sm text-foreground-subtle"
          data-workflow-overwrite-hint="true"
        >
          {overwriteHint}
        </p>
      ) : null}

      <div className="space-y-1.5 rounded-lg border border-border bg-surface px-2.5 py-2">
        {input.path === undefined ? null : (
          <MetadataRow
            label={intl.formatMessage({ id: "chat.permission.workflow.save.path" })}
            value={input.path}
            mono
          />
        )}
        {input.description === undefined ? null : (
          <MetadataRow
            key={`${request.requestId}:description`}
            label={intl.formatMessage({ id: "chat.permission.workflow.save.description" })}
            value={input.description}
            clamp
          />
        )}
        {input.whenToUse === undefined ? null : (
          <MetadataRow
            key={`${request.requestId}:whenToUse`}
            label={intl.formatMessage({ id: "chat.permission.workflow.save.whenToUse" })}
            value={input.whenToUse}
            clamp
          />
        )}
      </div>

      {input.args.length === 0 ? null : (
        <div className="flex flex-col gap-1.5">
          <p className="text-ui-sm font-medium text-foreground-subtle">
            {intl.formatMessage({ id: "chat.permission.workflow.save.args" })}
          </p>
          <WorkflowArgsTable
            args={allArgsShown ? input.args : input.args.slice(0, ARGS_PREVIEW_ROWS)}
          />
          {input.args.length > ARGS_PREVIEW_ROWS ? (
            <button
              type="button"
              aria-expanded={allArgsShown}
              className={DISCLOSURE_BUTTON_CLASS}
              data-workflow-save-args-toggle="true"
              onClick={() => setAllArgsShown((value) => !value)}
            >
              {allArgsShown
                ? intl.formatMessage({ id: "chat.permission.workflow.save.args.showFewer" })
                : intl.formatMessage(
                    { id: "chat.permission.workflow.save.args.showAll" },
                    { count: input.args.length },
                  )}
            </button>
          ) : null}
        </div>
      )}

      {input.script === undefined ? null : (
        <Collapsible open={scriptOpen} onOpenChange={setScriptOpen}>
          <CollapsibleTrigger className="flex min-w-0 items-center gap-1 rounded-md py-0.5 text-left text-ui-xs font-medium text-foreground-subtlest transition-colors hover:text-foreground-subtle">
            <ChevronRightIcon
              className={cn("size-3.5 shrink-0 transition-transform", scriptOpen && "rotate-90")}
            />
            <span className="min-w-0 truncate">{scriptToggleLabel}</span>
          </CollapsibleTrigger>
          <CollapsibleContent className="pt-1.5">
            <CodeBlock
              code={input.script}
              language="typescript"
              renderMermaid={false}
              showLineNumbers
            />
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
}
