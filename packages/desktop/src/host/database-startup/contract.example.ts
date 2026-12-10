import { tasksStorageWorkerDataSchema } from "./contract.js";
/** Host-constructed Worker input; file paths stay as given, and real opening and migration happen only in the Worker. */
export const exampleWorkerData = tasksStorageWorkerDataSchema.parse({
  path: "./tasks-index.sqlite",
});
