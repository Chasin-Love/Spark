# Project workflow

The completion card and run side panel use the same save controller; workflowRunSavedStore is the only cache of the saved workflow projection. The Agent saves a run's script, and the Host projectService decides the target project and cwd; callers must not infer device or ownership from identical paths.

Only a save success publishes the cached result; failures keep the original state. Re-running reuses the saved-workflow launcher, resolving the default target from the original session, or using the pick result when a project is explicitly chosen; existing session cwd is not rewritten. Queries and invalidation keep using the existing generation/key, and the side panel's distill request goes to the parent session.

The module only adjusts source boundaries, keeping read-only/gray gates, narrow screens, themes, and copy unchanged. Desktop/phone keep using the host's existing commands and continuous/replayable boundaries.
