import { useEffect, useState } from "react";
import { Info, Workflow } from "lucide-react";
import {
  TID_WORKFLOW_LAUNCH_ARG,
  TID_WORKFLOW_LAUNCH_DIALOG,
  TID_WORKFLOW_LAUNCH_ERROR,
  TID_WORKFLOW_LAUNCH_FIELDS,
  TID_WORKFLOW_LAUNCH_SUBMIT,
  TID_WORKFLOW_LAUNCH_TARGET,
  type SparkSavedWorkflowEntry,
} from "@spark/shared";
import { testId } from "@spark/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { Spinner } from "@/components/ui/spinner.js";
import { Switch } from "@/components/ui/switch.js";
import { cn } from "@/components/lib/utils.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { AutomationRunNowIcon } from "@/settings/AutomationDesignPrimitives.js";
import { SettingsFormTextarea } from "@/settings/SettingsFormTextarea.js";
import {
  findAutomationWorkspaceOptionByKey,
  reconcileAutomationWorkspaceSelectionKey,
  resolveAutomationWorkspaceSelectionKey,
  type AutomationWorkspaceOption,
} from "@/settings/automationWorkspaceOptions.js";
import {
  buildSavedWorkflowArgFields,
  collectSavedWorkflowArgs,
  type SavedWorkflowArgField,
  type SavedWorkflowArgFieldError,
} from "@/settings/saved-workflows/savedWorkflowArgsForm.js";
import type { SavedWorkflowLaunchError } from "@/settings/saved-workflows/useSavedWorkflowLauncher.js";

/** The DOM id of the argument control: both the label's htmlFor and the focus after validation failure rely on it. */
function workflowArgInputId(name: string): string {
  return `workflow-arg-${name}`;
}

interface SavedWorkflowLaunchDialogProps {
  entry: SparkSavedWorkflowEntry | null;
  /** Needed by both the scope badge and the text "Will run immediately in a new session of X"; it also decides the scope of the launch command. */
  scope: "project" | "global";
  /**
   * The project name in "Will run immediately in a new session of {project}": project tier = the project name it belongs to; global tier = the fallback name when no
   * "Run in" is selected (once selected, the selected project label is used).
   */
  projectLabel: string;
  onOpenChange: (open: boolean) => void;
  onSubmit: (
    entry: SparkSavedWorkflowEntry,
    args: Record<string, unknown>,
    target?: AutomationWorkspaceOption,
  ) => void;
  /**
   * "Run in" project candidates (passed only for global workflows). Passing it renders the selector;
   * an empty array means there is no local project to run in - render a hint and disable submit. When undefined the window is identical to the project tier word for word.
   */
  targets?: readonly AutomationWorkspaceOption[];
  /** The project key selected by default (the active project); when not among the candidates, fall back to the first candidate. */
  defaultTargetKey?: string | null;
  /**
   * Prefilled arguments: "Run again" on the completion card passes the set that this run ran with (given by the journal). Keys not in the declaration are ignored;
   * absence means laying out by the declared defaults (the hub's own "Run" is exactly this path).
   */
  initialArgs?: Record<string, unknown>;
  /** Launching: the main button is loading + disabled, to prevent repeated clicks (launcher.pending). */
  pending?: boolean;
  /** Launch failure: shown in the inline error area (title by reason + server message); on success the group closes the window and clears it. */
  error?: SavedWorkflowLaunchError | null;
}

/**
 * Argument window: header = Workflow icon + name (mono)
 * + scope badge + description; "Run in" (global tier); argument table; one line "Will run immediately in a new session of X"; main button
 * "Run". Clicking "Run" = a direct GUI launch (no model turn, no confirmation window): disabled while loading, a failure is shown in the inline error area
 * with the window kept, and on success the group closes the window and switches to the new session. A project tier with no arguments does not pop this window (the group launches directly).
 *
 * Bugfix (the window overflowed the viewport with many arguments): the window originally had no height limit, and the header, arguments, description, error area and button were all in one
 * non-scrolling block; DialogContent is vertically centered, so dozens of arguments pushed the title/close past the top edge of the viewport and "Cancel/Run"
 * past the bottom edge, the page itself did not scroll, and the whole window was unusable. The number of arguments is decided by the declaration with no upper bound, so the fix is in the layout: the window
 * has a height limit (growing with content up to the viewport minus margins), split into three segments, and only the middle one ("Run in" + arguments) scrolls itself, with the header and the bottom
 * (description, error area, button) pinned. See docs/dynamic-workflow/launch.md "The launch dialog".
 */
export function SavedWorkflowLaunchDialog({
  entry,
  scope,
  projectLabel,
  onOpenChange,
  onSubmit,
  targets,
  defaultTargetKey,
  initialArgs,
  pending = false,
  error = null,
}: SavedWorkflowLaunchDialogProps) {
  const { intl } = useSparkIntl();
  const [fields, setFields] = useState<SavedWorkflowArgField[]>([]);
  const [errors, setErrors] = useState<Record<string, SavedWorkflowArgFieldError>>({});
  const [targetKey, setTargetKey] = useState<string | null>(null);
  // The field to bring into view after validation fails. Every failure is a new object, so the same field failing twice in a row also scrolls again.
  const [revealRequest, setRevealRequest] = useState<{ name: string } | null>(null);

  // Bugfix: once the argument area scrolls on its own, the error field and its error text may be far outside the visible area, and after clicking "Run" nothing on screen
  // changes, which looks like a broken button. Put in an effect rather than the submit callback: wait until the error text has rendered, so the whole row (label +
  // control + error text) can scroll into view together; focus then lands on the control, and preventScroll keeps the browser from scrolling once more.
  useEffect(() => {
    if (!revealRequest) return;
    const control = document.getElementById(workflowArgInputId(revealRequest.name));
    if (!control) return;
    (control.closest("[data-workflow-arg-row]") ?? control).scrollIntoView({ block: "nearest" });
    control.focus({ preventScroll: true });
  }, [revealRequest]);

  useEffect(() => {
    setFields(buildSavedWorkflowArgFields(entry?.args, initialArgs));
    setErrors({});
  }, [entry, initialArgs]);

  // When candidates change keep a selection that is still valid, otherwise fall back to the default project, the first candidate or null (reconcile uses the same rule).
  useEffect(() => {
    if (!targets) {
      setTargetKey(null);
      return;
    }
    const defaultOption = defaultTargetKey
      ? findAutomationWorkspaceOptionByKey(targets, defaultTargetKey)
      : undefined;
    setTargetKey((current) =>
      reconcileAutomationWorkspaceSelectionKey(targets, current, defaultOption),
    );
  }, [targets, defaultTargetKey]);

  const hasTargets = targets !== undefined;
  const noLocalProject = hasTargets && targets.length === 0;
  const selectedTarget = targets
    ? findAutomationWorkspaceOptionByKey(targets, targetKey)
    : undefined;
  // "Will run immediately in a new session of {project}": the global tier uses the selected "Run in" project name, and the project tier uses the project name it belongs to.
  const noteProject = selectedTarget?.label ?? projectLabel;
  // The row count of the middle segment ("Run in" counts as one row). From three rows the content is necessarily taller than the 6rem lower bound, so only then is the lower bound given and shrinking allowed;
  // with one or two rows it simply does not shrink - if the lower bound were added unconditionally, the most common single-argument window would gain a stretch of blank space out of nowhere.
  const fieldRowCount = fields.length + (hasTargets ? 1 : 0);

  const scopeBadge = intl.formatMessage({
    id:
      scope === "global"
        ? "workflows.hub.launch.scope.global"
        : "workflows.hub.launch.scope.project",
  });

  const updateField = (name: string, value: string) => {
    setFields((current) =>
      current.map((field) => (field.name === name ? { ...field, value } : field)),
    );
    setErrors((current) => {
      if (!(name in current)) return current;
      const next = { ...current };
      delete next[name];
      return next;
    });
  };

  const handleSubmit = () => {
    if (!entry) return;
    if (noLocalProject || pending) return;
    const collected = collectSavedWorkflowArgs(fields);
    if (!collected.ok) {
      setErrors(collected.errors);
      // Take the first error field in declaration order.
      const firstInvalid = fields.find((field) => field.name in collected.errors);
      if (firstInvalid) setRevealRequest({ name: firstInvalid.name });
      return;
    }
    onSubmit(entry, collected.args, selectedTarget);
  };

  return (
    <Dialog open={entry !== null} onOpenChange={onOpenChange}>
      {/* Height cap + three sections: the form's min-h-0 lets the middle section shrink in the flex column; when the viewport is so short that even the two pinned sections do not fit,
          the middle section stops at its own lower limit, and the window's own overflow-y-auto handles overall scrolling as a fallback, so every section is still reachable. */}
      <DialogContent
        className="flex max-h-[min(calc(100dvh-2rem),45rem)] flex-col overflow-y-auto sm:max-w-[480px]"
        data-testid={TID_WORKFLOW_LAUNCH_DIALOG}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle className="flex items-center gap-2">
            <Workflow className="size-4 shrink-0 text-foreground-subtle" aria-hidden="true" />
            <span className="min-w-0 truncate font-mono">{entry?.name}</span>
            <span className="shrink-0 rounded-sm border border-border px-1.5 py-0.5 text-ui-xs font-normal leading-none text-foreground-subtlest">
              {scopeBadge}
            </span>
          </DialogTitle>
          {entry?.description ? (
            <p className="text-ui-sm text-foreground-subtle">{entry.description}</p>
          ) : null}
        </DialogHeader>
        <form
          className="flex min-h-0 flex-1 flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            handleSubmit();
          }}
        >
          {fieldRowCount > 0 ? (
            // Negative margin + equal padding: the scrollbar sits against the window edge, and the focus/error outline of controls is not clipped by overflow;
            // 2 units are left vertically, exactly covering the click hot zone where the Switch extends 8px beyond itself, otherwise a short form with only a switch
            // would gain a few pixels of scroll.
            // Bugfix (two scrollbars, inner and outer): the Radix Switch / Select inside a form each bring an absolutely positioned hidden
            // native control. When the scroll area is not the positioned ancestor, their containing block falls on DialogContent, while the static position is still
            // in a list thousands of pixels deep - not clipped by the scroll area, they instead push the window itself beyond its scrollable range, so the window gets one more
            // scrollbar on the outside. relative makes the scroll area the containing block, and these controls scroll along with the list.
            <div
              data-testid={TID_WORKFLOW_LAUNCH_FIELDS}
              className={cn(
                "relative -mx-4 -my-2 flex flex-col gap-4 overflow-y-auto overscroll-contain px-4 py-2",
                fieldRowCount >= 3 ? "min-h-24 flex-1" : "shrink-0",
              )}
            >
              {hasTargets ? (
                <div className="flex shrink-0 flex-col gap-1.5">
                  <span className="text-ui-base font-medium text-foreground">
                    {intl.formatMessage({ id: "workflows.hub.launch.target" })}
                  </span>
                  {noLocalProject ? (
                    <p className="text-ui-sm text-foreground-subtle">
                      {intl.formatMessage({ id: "workflows.hub.launch.noLocalProject" })}
                    </p>
                  ) : (
                    <Select value={targetKey ?? undefined} onValueChange={setTargetKey}>
                      <SelectTrigger data-testid={TID_WORKFLOW_LAUNCH_TARGET}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {targets.map((option) => {
                          const key = resolveAutomationWorkspaceSelectionKey(option);
                          return (
                            <SelectItem key={key} value={key}>
                              {option.label}
                            </SelectItem>
                          );
                        })}
                      </SelectContent>
                    </Select>
                  )}
                </div>
              ) : null}
              {fields.map((field) => {
                const fieldError = errors[field.name];
                const inputId = workflowArgInputId(field.name);
                const errorText = fieldError
                  ? intl.formatMessage({ id: `workflows.hub.launch.error.${fieldError}` })
                  : null;
                return (
                  <div
                    key={field.name}
                    data-workflow-arg-row={field.name}
                    className="flex shrink-0 flex-col gap-1.5"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <div className="flex items-center gap-2">
                          <label
                            htmlFor={inputId}
                            className="font-mono text-ui-base font-medium text-foreground"
                          >
                            {field.name}
                          </label>
                          {field.required ? (
                            <span className="rounded-sm border border-border px-1.5 py-0.5 text-ui-xs leading-none text-foreground-subtlest">
                              {intl.formatMessage({ id: "workflows.hub.launch.required" })}
                            </span>
                          ) : null}
                        </div>
                        {field.description ? (
                          <p className="text-ui-sm text-foreground-subtle">{field.description}</p>
                        ) : null}
                      </div>
                      {field.type === "boolean" ? (
                        <Switch
                          id={inputId}
                          data-testid={testId(TID_WORKFLOW_LAUNCH_ARG, field.name)}
                          checked={field.value === "true"}
                          onCheckedChange={(checked) =>
                            updateField(field.name, checked ? "true" : "false")
                          }
                        />
                      ) : null}
                    </div>
                    {field.type === "json" ? (
                      <SettingsFormTextarea
                        id={inputId}
                        data-testid={testId(TID_WORKFLOW_LAUNCH_ARG, field.name)}
                        className={cn("min-h-20 font-mono", fieldError && "border-destructive")}
                        value={field.value}
                        aria-invalid={Boolean(fieldError)}
                        onChange={(event) => updateField(field.name, event.target.value)}
                      />
                    ) : field.type === "boolean" ? null : (
                      <Input
                        id={inputId}
                        data-testid={testId(TID_WORKFLOW_LAUNCH_ARG, field.name)}
                        type={field.type === "number" ? "number" : "text"}
                        inputMode={field.type === "number" ? "decimal" : undefined}
                        className={cn("font-mono", fieldError && "border-destructive")}
                        value={field.value}
                        aria-invalid={Boolean(fieldError)}
                        onChange={(event) => updateField(field.name, event.target.value)}
                      />
                    )}
                    {errorText ? <p className="text-ui-sm text-destructive">{errorText}</p> : null}
                  </div>
                );
              })}
            </div>
          ) : null}
          <div className="flex shrink-0 flex-col gap-4">
            <div className="flex items-start gap-2 rounded-lg bg-surface px-3 py-2.5 text-ui-base text-foreground-subtle">
              <span className="flex size-5 shrink-0 items-center justify-center">
                <Info className="size-4" aria-hidden="true" />
              </span>
              <p className="min-w-0 leading-5">
                {intl.formatMessage({ id: "workflows.hub.launch.note" }, { project: noteProject })}
              </p>
            </div>
            {error ? (
              <div
                data-testid={TID_WORKFLOW_LAUNCH_ERROR}
                className="flex flex-col gap-1.5 rounded-lg border border-destructive/40 px-3 py-2.5"
              >
                <p className="text-ui-sm font-medium text-destructive">
                  {intl.formatMessage({ id: `workflows.hub.launch.error.${error.reason}` })}
                </p>
                {error.message ? (
                  <pre className="max-h-40 min-w-0 overflow-auto whitespace-pre-wrap break-words font-mono text-ui-sm text-foreground-subtle">
                    {error.message}
                  </pre>
                ) : null}
              </div>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="lg"
                disabled={pending}
                onClick={() => onOpenChange(false)}
              >
                {intl.formatMessage({ id: "workflows.hub.launch.cancel" })}
              </Button>
              <Button
                type="submit"
                size="lg"
                data-icon="inline-start"
                data-testid={TID_WORKFLOW_LAUNCH_SUBMIT}
                disabled={noLocalProject || pending}
              >
                {pending ? (
                  <Spinner className="size-4" />
                ) : (
                  <AutomationRunNowIcon className="size-4" aria-hidden="true" />
                )}
                {intl.formatMessage({ id: "workflows.hub.launch.submit" })}
              </Button>
            </DialogFooter>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
