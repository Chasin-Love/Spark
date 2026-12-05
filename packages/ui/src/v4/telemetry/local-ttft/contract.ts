/** The Renderer exclusively owns the send and render clocks; callers only report the actual boundaries. */
export {
  LocalTtftObserver,
  getLocalTtftObserver,
  setLocalTtftObserver,
} from "./localTtftObserver.js";
