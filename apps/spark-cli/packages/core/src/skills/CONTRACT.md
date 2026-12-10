# skill-live-catalog

For the full spec see `docs/skills-live-catalog.md`.

Intent: open sessions follow changes in the skill catalog, the model-visible list is append-only, and the prompt prefix stays byte-stable.

Invariants:

- The only truth is the process-level catalog snapshot; the listing announcement, the Skill tool and the session reference catalog read the same copy, and no IO is done within a step.
- The announced set is replayed only from `skillsListingDelta` in the effective history; old records without it do not count, and a full list is added once after the upgrade.
- Added or content-changed rows append an announcement, and deletions are not announced; a list already sent is not rewritten (cold recovery and rewind do not rewrite it either).
- The announcement is persisted first and committed to history only on success; `skillsListingDelta` is a loose field and adds no top-level source.
- When the Skill tool misses, it flushes once and then decides again, without relying on waiting.
