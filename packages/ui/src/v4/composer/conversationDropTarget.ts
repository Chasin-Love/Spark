import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type DragEventHandler,
  type RefObject,
} from "react";

/**
 * The file-drop interface that ConversationComposer exposes to the outer conversation surface.
 *
 * The controller only routes to the existing composer inside the renderer; it creates no second upload state machine
 * and does not change the transport boundary of desktop continuous / web-remote-replayable.
 */
export interface ConversationDropTargetController {
  active: boolean;
  kind: "attachment" | "workspace" | null;
  onDragOver: DragEventHandler<HTMLElement>;
  onDragLeave: DragEventHandler<HTMLElement>;
  onDrop: DragEventHandler<HTMLElement>;
}

/** Register the current owner; cleanup can only revoke this binding and must not clear a later Composer. */
export type RegisterConversationDropTarget = (
  controller: ConversationDropTargetController,
) => () => void;

type DropTargetDisplay = Pick<ConversationDropTargetController, "active" | "kind">;
type DropTargetBinding = { controller: ConversationDropTargetController };

function createDropTargetForwarders(current: RefObject<DropTargetBinding | null>) {
  return {
    onDragOver: ((event) =>
      current.current?.controller.onDragOver(event)) as DragEventHandler<HTMLElement>,
    onDragLeave: ((event) =>
      current.current?.controller.onDragLeave(event)) as DragEventHandler<HTMLElement>,
    onDrop: ((event) => current.current?.controller.onDrop(event)) as DragEventHandler<HTMLElement>,
  };
}

/** The parent surface keeps only display state and a stable forwarding entry; the actual callbacks are held only by the current binding. */
export function useConversationDropTarget(upstream?: RegisterConversationDropTarget) {
  const current = useRef<DropTargetBinding | null>(null);
  const [display, setDisplay] = useState<DropTargetDisplay | null>(null);
  const forwarders = useMemo(() => createDropTargetForwarders(current), []);
  const register = useCallback<RegisterConversationDropTarget>(
    (controller) => {
      const binding = { controller };
      current.current = binding;
      const releaseUpstream = upstream?.(controller);
      // Bug cause: the parent component state held the raw callbacks, and their shared closure chained successive Composer/SessionPane instances into a history chain.
      // Copy only display scalars; even if an old closure holds the forwarding entry, it can only reach the current owner.
      setDisplay((previous) =>
        previous?.active === controller.active && previous.kind === controller.kind
          ? previous
          : { active: controller.active, kind: controller.kind },
      );
      return () => {
        releaseUpstream?.();
        if (current.current !== binding) return;
        current.current = null;
        setDisplay(null);
      };
    },
    [upstream],
  );
  const controller = useMemo<ConversationDropTargetController | null>(
    () => (display ? { ...display, ...forwarders } : null),
    [display, forwarders],
  );
  return [controller, register] as const;
}
