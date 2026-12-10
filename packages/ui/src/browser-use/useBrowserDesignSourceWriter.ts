import { useCallback, useEffect, useRef } from "react";
import type { IFileService } from "@spark/services";
import {
  locateSourceCssVariable,
  locateSourceElement,
  rewriteSourceCssVariable,
  rewriteSourceElement,
  type DesignRuntimeCommand,
  type DesignSelectedElement,
} from "@spark/design-runtime";
import { fileUrlToLocalPath, liveReloadPathKey } from "@/browser-use/useBrowserFileLiveReload.js";
import { toast } from "@/components/ui/toast.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";

// The properties panel's write-back to the source file and undo (docs/browser-use/2026-11-03-browser-design-mode-spec.md section 5).
// The source file is the single truth: every write first reads the current content, changes on top of it, and writes back with a "still the copy that was read" check; undo likewise requires the file to still be that write's result.
// The page does not refresh: after a successful write, the style / text / variable value changed in the source is placed directly onto the page, keeping page and source consistent.
// When the write fails, the page is reverted against the source this task actually read; if the page changed while the task queued (navigation, refresh to another address), it is voided and never touches the new page.

/** One write-back's effect on the page: undo / redo restores the page to its pre-write / post-write look by it */
interface ElementChange {
  selector: string;
  styleBefore: string | null;
  styleAfter: string | null;
  textBefore?: string;
  textAfter?: string;
}

interface VariableChange {
  name: string;
  before: string;
  after: string;
}

interface WriteEntry {
  path: string;
  before: string;
  after: string;
  elements: ElementChange[];
  variables: VariableChange[];
}

type WritePlan = Omit<WriteEntry, "path" | "before">;

/** written: written into the source file; failed: not written (hinted, page reverted); stale: the page changed while queued, nothing is touched anymore */
export type DesignWriteResult = "written" | "failed" | "stale";

/** The selected elements' situation in the current source: readable false means the source file is unreadable (not UTF-8, too large, read/write error) */
export interface DesignSourceCheck {
  readable: boolean;
  elements: Array<{ located: boolean; textWritable: boolean }>;
}

export interface DesignElementEdit {
  selection: DesignSelectedElement;
  /** CSS property name -> value (null deletes) */
  styles?: Record<string, string | null>;
  text?: string;
}

/** The last few write-back contents recognized as "written by itself" */
const OWN_WRITE_HISTORY = 4;

/** Only a local HTML file can be written back (a zcode-html:// preview address is swapped back to the source file by fileUrlToLocalPath); other pages are null */
export function designSourcePath(pageUrl: string): string | null {
  const path = fileUrlToLocalPath(pageUrl);
  return path && /\.html?$/iu.test(path) ? path : null;
}

export function useBrowserDesignSourceWriter({
  fileService,
  pageKey,
  pageUrl,
  run,
  setVariablePreview,
}: {
  fileService: IFileService | undefined;
  /** On a page change, the undo stack and queued tasks are voided */
  pageKey: string;
  pageUrl: string;
  run: (command: DesignRuntimeCommand) => Promise<unknown>;
  /** The preview values of CSS variables on the page are managed by useBrowserDesignMode; this tells it on write / undo / revert */
  setVariablePreview: (name: string, value: string | null) => void;
}) {
  const { intl } = useSparkIntl();
  const path = designSourcePath(pageUrl);
  const undoRef = useRef<WriteEntry[]>([]);
  const redoRef = useRef<WriteEntry[]>([]);
  // Writes are serial: reading before the previous write finishes would change on top of the old content, and the check would necessarily fail
  const queueRef = useRef<Promise<unknown>>(Promise.resolve());
  // Bugfix (!3450 Q-design-write-page-generation): queued / in-flight tasks used to keep updating the undo stack after a page change and
  // send commands to the current (now the new page's) runtime. Now a task records the page generation at enqueue and is voided when it mismatches after any await.
  const generationRef = useRef(0);
  /**
   * This tab's last written content: when auto-refresh sees the file content identical to it, it does not refresh (the page already looks that way).
   * Bugfix (!3450 Q-design-own-writes-scope): it used to be a global per-path table that never expired, so writes by another tab, or an external restore to the same content later,
   * would all be taken as "written by itself" and skip the refresh. Now it belongs only to this tab, and reading different content (changed externally) or a page change voids it.
   */
  // On back-to-back write-backs the file event arrives late: when the first write's event comes, the file may already hold the second write's content. Record the content about to be written beforehand,
  // plus the last few writes whose events have not arrived; a match on any counts as self-written, otherwise two consecutive self write-backs would be mistaken for an external change and refresh the whole page;
  // once matched, it and all earlier ones are consumed
  const ownWriteRef = useRef<{ key: string; contents: string[] } | null>(null);

  useEffect(() => {
    generationRef.current += 1;
    undoRef.current = [];
    redoRef.current = [];
    ownWriteRef.current = null;
  }, [pageKey]);

  const warn = useCallback(
    (id: string) =>
      toast(intl.formatMessage({ id }), {
        variant: "warning",
        position: "bottom-center",
        dedupeKey: `browser-design-${id}`,
      }),
    [intl],
  );

  /** Serial execution; the task gets alive(), which turns false after the page changes */
  const enqueue = useCallback(<T>(task: (alive: () => boolean) => Promise<T>): Promise<T> => {
    const generation = generationRef.current;
    const next = queueRef.current.then(() => task(() => generationRef.current === generation));
    queueRef.current = next.catch(() => undefined);
    return next;
  }, []);

  const read = useCallback(async (): Promise<string | null> => {
    if (!path || !fileService) return null;
    try {
      return (await fileService.readDesignSourceFile({ path })).content;
    } catch (error) {
      logger.warn("[BrowserDesign] Failed to read the source file", {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }, [fileService, path]);

  /** changed: the file is no longer the copy that was read; error: read/write failed (permissions, disk, etc.) - the two hint differently */
  const write = useCallback(
    async (expected: string, content: string): Promise<"written" | "changed" | "error"> => {
      if (!path || !fileService) return "error";
      const key = liveReloadPathKey(path);
      const previous = ownWriteRef.current?.key === key ? ownWriteRef.current.contents : [];
      const own = { key, contents: [...previous.slice(-(OWN_WRITE_HISTORY - 1)), content] };
      ownWriteRef.current = own;
      // Not written: drop the content pre-recorded this time
      const forget = () => {
        if (ownWriteRef.current === own) ownWriteRef.current = { key, contents: previous };
      };
      try {
        const { written } = await fileService.writeDesignSourceFile({
          path,
          expectedContent: expected,
          content,
        });
        if (!written) forget();
        return written ? "written" : "changed";
      } catch (error) {
        forget();
        logger.warn("[BrowserDesign] Failed to write the source file", {
          error: error instanceof Error ? error.message : String(error),
        });
        return "error";
      }
    },
    [fileService, path],
  );

  /** The auto-refresh question: whether this main-HTML change was written by this tab itself */
  const isOwnWrite = useCallback(
    async (changedPath: string): Promise<boolean> => {
      const own = ownWriteRef.current;
      if (!own || own.key !== liveReloadPathKey(changedPath) || !fileService) return false;
      try {
        const { content } = await fileService.readDesignSourceFile({ path: changedPath });
        if (own.contents.includes(content)) {
          // A match on the i-th write consumes it and all earlier ones, keeping only the later ones whose events have not arrived:
          // an already-confirmed version no longer counts as self-written, and an external change back to it refreshes as usual (!3450 CR-01). Duplicate notifications of the same write are deduped by auto-refresh via the file fingerprint
          const current = ownWriteRef.current;
          const index = current?.key === own.key ? current.contents.indexOf(content) : -1;
          if (current && index >= 0) {
            ownWriteRef.current = { key: current.key, contents: current.contents.slice(index + 1) };
          }
          return true;
        }
      } catch {
        // If it cannot be read, treat it as someone else's change: refresh
      }
      // Content changed: a later change back to this content is someone else's, no longer recognized
      if (ownWriteRef.current === own) ownWriteRef.current = null;
      return false;
    },
    [fileService],
  );

  /** Whether these selected elements can be written back (findable by path in the source), and whether their text can be edited (the source contains only text) */
  const checkWritable = useCallback(
    async (selections: readonly DesignSelectedElement[]): Promise<DesignSourceCheck> => {
      const source = await read();
      return {
        readable: source !== null,
        elements: selections.map((selection) => {
          const location = source === null ? null : locateSourceElement(source, selection.source);
          return { located: location !== null, textWritable: location?.text != null };
        }),
      };
    },
    [read],
  );

  const applyToPage = useCallback(
    (entry: Pick<WriteEntry, "elements" | "variables">, direction: "before" | "after") => {
      for (const change of entry.elements) {
        const style = direction === "before" ? change.styleBefore : change.styleAfter;
        void run({ type: "set-element-style", selector: change.selector, style });
        const text = direction === "before" ? change.textBefore : change.textAfter;
        if (text !== undefined)
          void run({ type: "set-element-text", selector: change.selector, text });
      }
      for (const change of entry.variables) {
        setVariablePreview(change.name, direction === "before" ? change.before : change.after);
      }
    },
    [run, setVariablePreview],
  );

  /**
   * plan computes the change against the source read by this task; revert, when nothing was written, pulls the page back to the source read this time
   * (null when the source is unreadable; revert then decides on its own what to return to).
   */
  const commit = useCallback(
    (plan: (source: string) => WritePlan | null, revert: (source: string | null) => void) =>
      enqueue(async (alive): Promise<DesignWriteResult> => {
        if (!path) return "failed";
        const before = await read();
        if (!alive()) return "stale";
        const fail = (messageId: string): DesignWriteResult => {
          warn(messageId);
          revert(before);
          return "failed";
        };
        if (before === null) return fail("browser.design.source.writeFailed");
        const result = plan(before);
        if (!result) return fail("browser.design.source.notFound");
        if (result.after === before) return "written";
        const outcome = await write(before, result.after);
        // The file may already be written, but the page changed: the new page loads from the source, so leave it alone
        if (!alive()) return "stale";
        if (outcome !== "written") {
          return fail(
            outcome === "changed"
              ? "browser.design.source.changed"
              : "browser.design.source.writeFailed",
          );
        }
        const entry = { path, before, ...result };
        undoRef.current.push(entry);
        redoRef.current = [];
        applyToPage(entry, "after");
        return "written";
      }),
    [applyToPage, enqueue, path, read, warn, write],
  );

  /** Editing elements: each element is relocated on the source after the previous edit finished (earlier changes shift later offsets) */
  const commitElements = useCallback(
    (edits: readonly DesignElementEdit[]) =>
      commit(
        (source) => {
          let after = source;
          const elements: ElementChange[] = [];
          for (const edit of edits) {
            const location = locateSourceElement(after, edit.selection.source);
            if (!location) return null;
            const next = rewriteSourceElement(after, location, {
              ...(edit.styles ? { styles: edit.styles } : {}),
              ...(edit.text !== undefined ? { text: edit.text } : {}),
            });
            if (next === null) return null;
            const written = locateSourceElement(next, edit.selection.source);
            elements.push({
              selector: edit.selection.element.selector ?? "",
              styleBefore: location.style?.value ?? null,
              styleAfter: written?.style?.value ?? null,
              // The pre-write text takes the source read this time (!3450 Q-design-rollback-baseline), not the snapshot from selection time
              ...(edit.text !== undefined
                ? { textBefore: location.text?.value ?? "", textAfter: edit.text }
                : {}),
            });
            after = next;
          }
          return { after, elements, variables: [] };
        },
        (source) => {
          // Bugfix (!3450 Q-design-rollback-baseline): revert against the source this task read, not the selection snapshot at commit time:
          // on consecutive commits the previous one has already been written while the snapshot still holds an earlier look, and reverting by the snapshot would erase the previous result too.
          // Only when the source is unreadable does it fall back to the selection snapshot.
          for (const edit of edits) {
            const selector = edit.selection.element.selector ?? "";
            const location =
              source === null ? null : locateSourceElement(source, edit.selection.source);
            const style = location
              ? (location.style?.value ?? null)
              : edit.selection.styleAttribute;
            void run({ type: "set-element-style", selector, style });
            const text = location?.text?.value ?? edit.selection.editable.text;
            if (edit.text !== undefined && text !== null) {
              void run({ type: "set-element-text", selector, text });
            }
          }
        },
      ),
    [commit, run],
  );

  const commitVariable = useCallback(
    (name: string, value: string) =>
      commit(
        (source) => {
          const range = locateSourceCssVariable(source, name);
          const after = range ? rewriteSourceCssVariable(source, name, value) : null;
          if (!range || after === null) return null;
          const before = source.slice(range.start, range.end);
          return { after, elements: [], variables: [{ name, before, after: value }] };
        },
        (source) => {
          // Revert the preview by the values in the source read this time; if unreadable, drop the preview and return to the page stylesheet's values
          const range = source === null ? null : locateSourceCssVariable(source, name);
          setVariablePreview(
            name,
            source !== null && range ? source.slice(range.start, range.end) : null,
          );
        },
      ),
    [commit, setVariablePreview],
  );

  const step = useCallback(
    (redo: boolean) =>
      enqueue(async (alive): Promise<DesignWriteResult> => {
        const from = redo ? redoRef.current : undoRef.current;
        const entry = from[from.length - 1];
        if (!entry) return "failed";
        const current = await read();
        if (!alive()) return "stale";
        const expected = redo ? entry.before : entry.after;
        const outcome =
          current === expected
            ? await write(expected, redo ? entry.after : entry.before)
            : "changed";
        if (!alive()) return "stale";
        // The file was changed by the Agent or someone else after this: restoring would erase those changes along with it, so no restore, and the undo stack is voided
        if (outcome !== "written") {
          undoRef.current = [];
          redoRef.current = [];
          warn("browser.design.source.undoUnavailable");
          return "failed";
        }
        from.pop();
        (redo ? undoRef : redoRef).current.push(entry);
        applyToPage(entry, redo ? "after" : "before");
        return "written";
      }),
    [applyToPage, enqueue, read, warn, write],
  );

  return {
    /** The page is a local HTML file and can be written back */
    canWrite: path !== null && fileService !== undefined,
    fileName: path?.split(/[\\/]/u).pop() ?? null,
    checkWritable,
    commitElements,
    commitVariable,
    isOwnWrite,
    undo: useCallback(() => step(false), [step]),
    redo: useCallback(() => step(true), [step]),
  };
}
