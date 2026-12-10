import type { ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  DndContext,
  PointerSensor,
  KeyboardSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import type { VirtualProject } from "@/project-sidebar/contract.js";
import { projectKey } from "@/project-sidebar/view.js";

// Bug root cause: inline options make useSensor rebuild activators/listeners on every directory update,
// piercing the project memo through the drag Context. The configuration does not change with task activity, so keeping the same object is enough.
const pointerOptions = { activationConstraint: { distance: 6 } };
const keyboardOptions = { coordinateGetter: sortableKeyboardCoordinates };

/** Reason: native HTML drag and drop changes order only after drop, lacking the adjacent-row displacement animation of the old project tree. */
export function SortableProjects({
  projects,
  renderProject,
  onReorder,
}: {
  projects: VirtualProject[];
  renderProject(project: VirtualProject): ReactNode;
  onReorder(active: string, over: string): void;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, pointerOptions),
    useSensor(KeyboardSensor, keyboardOptions),
  );
  // A new items array pierces the row memo through SortableContext; publish only when members or order change.
  const selectItemIds = useShallow((items: VirtualProject[]) => items.map(projectKey));
  const itemIds = selectItemIds(projects);
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={({ active, over }) => {
        if (over && active.id !== over.id) onReorder(String(active.id), String(over.id));
      }}
    >
      <SortableContext items={itemIds} strategy={verticalListSortingStrategy}>
        {projects.map(renderProject)}
      </SortableContext>
    </DndContext>
  );
}
