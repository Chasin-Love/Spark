// The discovery barrel used to expose monotonicity and the mutation API together,
// forming a second exposure path: consumers might bypass the independent subpath, and the Desktop build also failed to start because of a bad re-export.
// Single source requires "one API has exactly one exposure path": this file exports only the config/digest
// that discovery needs; mutation and monotonicity must be consumed directly from their own package subpaths.
export * from "./workspace-hook-config.js";
export * from "./workspace-hook-digest.js";
