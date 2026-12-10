# CLI subagent configuration

A pure parsing module; the standalone CLI loader injects the text and the disabled state; the Host ready snapshot is used directly, without re-parsing. Parsing keeps the source, namespace and diagnostics, and the fallback only provides an empty dynamic config, and cannot read the disk or restore an old template.

The initialization and per-turn read timing is still the responsibility of the bootstrap owner; this module owns no cache, child session or side effects.
