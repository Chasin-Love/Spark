# Selectable project directories

Projects and local entries are still written exclusively by their original Host services. This module assembles one candidate set through two read-only ports, shared by config directories and execution definitions; it owns no cache, tab, connection, or task.

membershipId and entry ID are validated before and after entry reads. Late returns after offline, removal, or remove-then-readd cannot join results; a remote read failure is not treated as a local project. With no remote directory port, only the current owner is read. Empty roots are kept for prepareSession initialization at submit; soft-deleted projects offer no new candidates.

Selection IDs use the full Host + project ID pair; projects cannot be merged by cwd. The ID plays no part in workspace identity, execution paths, or database keys. Directory results do not change desktop continuous / mobile replayable attachment and owner semantics.
