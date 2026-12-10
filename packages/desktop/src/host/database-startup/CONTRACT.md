# Host database startup

The Host Worker is the only executor of the app library's startup preparation. After the host validates the progress/done/failed frames it updates the startup state; the input carries only the database path.

It first reads the old settings, then calls the startup entry of project-storage to migrate and maintain indexes, and sends done when finished; on failure it keeps the structured error and the migration facts already committed. All exit paths close the MessagePort. This order avoids empty settings being booked first and then the old project seed being unrecoverable.

The build artifact is still host/tasksStorageWorker.js, and cancellation, timeout and process generation are still handled by the host's original manager; historical SQL, checksum and attachments are not changed.
