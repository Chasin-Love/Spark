/** Selection items are isolated only by Host/project, and carry no workspace identity or path semantics. */
export function projectSelectionId(project: { hostId: string; id: string }): string {
  return JSON.stringify([project.hostId, project.id]);
}
