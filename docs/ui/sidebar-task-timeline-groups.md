# Sidebar Task Timeline Groups

The sidebar timeline view groups by time using the current sort field:

- `updatedAt`: used when sorting by update time.
- `createdAt`: used when sorting by creation time.

Group order runs from specific to coarse:

1. Today
2. Yesterday
3. 2 days ago / 3 days ago
4. This week
5. Last week
6. This month
7. Last month
8. Earlier

Week grouping picks the natural week start from the current UI language: Sunday for English, Monday for Chinese. Grouping logic lives only in the UI layer; the service still provides raw task timestamps, keeping display copy and locale rules out of the task data layer.
