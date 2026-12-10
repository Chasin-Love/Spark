import { useEffect, useMemo, useRef, useState } from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { ArrowUpRightIcon, CheckIcon, CopyIcon, XIcon } from "lucide-react";
import { PreviewPane } from "@/PreviewPane.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { addGlanceListener, glanceBadgeFor } from "@/lib/glanceRequest.js";
import { buildFileLinkLineFocus, type CodeViewerSource } from "@/lib/codeViewer.js";
import { getPathLeaf } from "@/lib/path.js";
import { requestWorkspacePathOpen } from "@/lib/workspacePathNavigation.js";
import type { MessageFileLinkTarget } from "@/components/ai-elements/message.js";

const CLOSE_ANIMATION_MS = 160;

function RoundButton({
  label,
  testId,
  onClick,
  children,
}: {
  label: string;
  testId: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      data-testid={testId}
      onClick={onClick}
      className="flex size-11 items-center justify-center rounded-full border border-black/10 bg-white/95 text-[#1b1b2a] shadow-lg transition-transform hover:scale-105 active:scale-95 motion-reduce:transition-none"
    >
      {children}
    </button>
  );
}

/**
 * Floating preview card for Alt+click on a file link (Zen Glance idea, own code). Large rounded card over a blurred,
 * dimmed chat; round buttons float just outside the card on its RIGHT side, stacked near the top: close, open in side
 * pane, copy path. Esc or a click outside closes. Opens and closes in 0.15 s (fade plus slight scale).
 */
export function GlanceHost() {
  const { intl } = useSparkIntl();
  const [target, setTarget] = useState<MessageFileLinkTarget | null>(null);
  const [open, setOpen] = useState(false);
  // v50: copy feedback without new text: check icon on success, X icon on failure, for 1.5 s.
  const [copyState, setCopyState] = useState<"idle" | "ok" | "fail">("idle");
  const clearTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () =>
      addGlanceListener((next) => {
        if (clearTimer.current) clearTimeout(clearTimer.current);
        setTarget(next);
        setOpen(true);
      }),
    [],
  );
  useEffect(
    () => () => {
      if (clearTimer.current) clearTimeout(clearTimer.current);
    },
    [],
  );
  const close = () => {
    setOpen(false);
    if (clearTimer.current) clearTimeout(clearTimer.current);
    clearTimer.current = setTimeout(() => setTarget(null), CLOSE_ANIMATION_MS);
  };
  const source = useMemo<CodeViewerSource | null>(
    () =>
      target
        ? {
            type: "file",
            title: getPathLeaf(target.path),
            path: target.path,
            ...buildFileLinkLineFocus(target.lineRanges),
            workspacePath: target.workspacePath,
            workspaceIdentity: target.workspaceIdentity,
            workspaceRemoteSessionId: target.workspaceRemoteSessionId,
          }
        : null,
    [target],
  );
  if (!target || !source) return null;
  const badge = glanceBadgeFor(target.path);
  const shownPath = target.relativePath || target.path;
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => (next ? undefined : close())}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[3px] duration-150 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 motion-reduce:animate-none" />
        <DialogPrimitive.Content
          data-testid="glance-card"
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-50 h-[min(86vh,780px)] w-[min(72vw,1040px)] -translate-x-1/2 -translate-y-1/2 duration-150 [app-region:no-drag] data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 motion-reduce:animate-none"
        >
          <div className="flex h-full w-full flex-col overflow-hidden rounded-3xl border border-border bg-background shadow-[0_24px_80px_rgba(0,0,0,0.45),0_4px_16px_rgba(0,0,0,0.2)]">
            <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-4">
              <span
                aria-hidden="true"
                data-testid="glance-badge"
                className="flex size-8 shrink-0 items-center justify-center rounded-lg text-[11px] font-semibold text-white"
                style={{ backgroundColor: badge.color }}
              >
                {badge.text}
              </span>
              <div className="min-w-0 flex-1">
                <DialogPrimitive.Title className="truncate text-ui-sm font-semibold leading-tight text-foreground">
                  {getPathLeaf(target.path)}
                </DialogPrimitive.Title>
                <div className="truncate text-ui-xs leading-tight text-foreground-subtle" title={target.path}>
                  {shownPath}
                </div>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-auto">
              <PreviewPane source={source} onClose={close} workspacePath={target.workspacePath} />
            </div>
          </div>
          <div
            data-testid="glance-buttons"
            className="absolute left-full top-4 ml-3 flex flex-col gap-3"
          >
            <RoundButton label={intl.formatMessage({ id: "common.close" })} testId="glance-close" onClick={close}>
              <XIcon className="size-5" />
            </RoundButton>
            <RoundButton
              label={intl.formatMessage({ id: "glance.expand" })}
              testId="glance-expand"
              onClick={() => {
                const next = target;
                close();
                requestWorkspacePathOpen(next);
              }}
            >
              <ArrowUpRightIcon className="size-5" />
            </RoundButton>
            <RoundButton
              label={intl.formatMessage({ id: "glance.copyPath" })}
              testId="glance-copy-path"
              onClick={() => {
                const done = (state: "ok" | "fail") => {
                  setCopyState(state);
                  setTimeout(() => setCopyState("idle"), 1500);
                };
                if (!navigator.clipboard) {
                  done("fail");
                  return;
                }
                navigator.clipboard.writeText(target.path).then(() => done("ok"), () => done("fail"));
              }}
            >
              {copyState === "ok" ? <CheckIcon className="size-5" /> : copyState === "fail" ? <XIcon className="size-5" /> : <CopyIcon className="size-5" />}
            </RoundButton>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
