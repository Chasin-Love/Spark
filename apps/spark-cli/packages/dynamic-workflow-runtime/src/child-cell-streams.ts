/**
 * The second bootstrap script segment of the cell: the pipeline primitives channel / future, and stall detection.
 * （docs/dynamic-workflow/authoring.md「Streams」、execution-engine.md「The vm cell」）。
 *
 * Why its own module: childMain of child-source.ts is under the self-containment constraint (`toString()` inlined into the entry file,
 * module-scope bindings forbidden), so this text cannot be a module-level constant of it; kept inside BOOTSTRAP it would burst the single-file
 * line cap. So {@link renderChildEntry} inlines it into the entry file as a literal like the payload, `start`
 * hands it to childMain via deps, and childMain runs it inside the **same context** after BOOTSTRAP.
 *
 * The contract (the seam with BOOTSTRAP): depends only on the four context globals BOOTSTRAP built with `var`/function -
 * `__pending` (the in-flight request table), `__settled` (whether complete was sent), `__complete(ok, payload)`,
 * `globalThis.__host`; and produces three - `__host.channel`, `__host.future`, `globalThis.__checkStalled`.
 * Pure JS, no backtick / ${} (safe to inline), same rule as BOOTSTRAP.
 *
 * Determinism: every channel delivery is the deterministic consequence of the host settlement order (the engine replays it), so it never touches the journal
 * or the wire. Performance: both queues read as "array + head index", send / next both O(1), compacting once when the consumed prefix outgrows the living
 * part.
 */
export const CELL_STREAMS_BOOTSTRAP = String.raw`
"use strict";

// -- Pipeline primitives: channel / future --
var __channels = [];
var __parkedReceivers = 0;
var __CHANNEL_COMPACT_MIN = 1024;
var __END = Object.freeze({ value: undefined, done: true });

function __channel(name) {
  var label = name === undefined || name === null ? "channel #" + (__channels.length + 1) : String(name);
  var state = { label: label, items: [], head: 0, waiters: [], waitHead: 0, closed: false };
  __channels.push(state);

  function compact() {
    if (state.head >= __CHANNEL_COMPACT_MIN && state.head * 2 >= state.items.length) {
      state.items = state.items.slice(state.head);
      state.head = 0;
    }
    if (state.waitHead >= __CHANNEL_COMPACT_MIN && state.waitHead * 2 >= state.waiters.length) {
      state.waiters = state.waiters.slice(state.waitHead);
      state.waitHead = 0;
    }
  }
  function takeWaiter() {
    if (state.waitHead >= state.waiters.length) return undefined;
    var waiter = state.waiters[state.waitHead];
    state.waiters[state.waitHead] = undefined;
    state.waitHead += 1;
    __parkedReceivers -= 1;
    compact();
    return waiter;
  }
  function next() {
    if (state.head < state.items.length) {
      var item = state.items[state.head];
      state.items[state.head] = undefined;
      state.head += 1;
      compact();
      return Promise.resolve({ value: item, done: false });
    }
    if (state.closed) return Promise.resolve(__END);
    return new Promise(function (resolve) {
      state.waiters.push(resolve);
      __parkedReceivers += 1;
    });
  }
  var channel = {
    send: function (item) {
      if (state.closed) {
        var err = new Error("Channel \"" + state.label + "\" is closed: send() after close(). The stage that produces into a channel owns its close; close it in a finally once every producer has finished.");
        err.name = "ChannelClosed";
        err.code = "ChannelClosed";
        throw err;
      }
      var waiter = takeWaiter();
      if (waiter !== undefined) waiter({ value: item, done: false });
      else state.items.push(item);
    },
    close: function () {
      if (state.closed) return;
      state.closed = true;
      for (var waiter = takeWaiter(); waiter !== undefined; waiter = takeWaiter()) waiter(__END);
    },
  };
  channel[Symbol.asyncIterator] = function () {
    var iterator = {
      next: next,
      return: function () {
        return Promise.resolve(__END);
      },
    };
    iterator[Symbol.asyncIterator] = function () {
      return iterator;
    };
    return iterator;
  };
  return channel;
}

function __future(body) {
  // Invoked immediately, its promise returned verbatim: future is the named form of an async IIFE. A synchronous throw becomes a rejection,
  // so "one stage failed" always travels the join path instead of escaping synchronously from the future() call site.
  try {
    var result = body();
    return result instanceof Promise ? result : Promise.resolve(result);
  } catch (e) {
    return Promise.reject(e);
  }
}

// -- Stall detection (execution-engine.md "The vm cell") --
// A cell has no timers, no I/O: only a host response can wake a suspended script. So "no in-flight request, microtasks
// drained, script unfinished" is "nothing will ever happen again". The outer realm calls it once after each response delivery and
// once after __execute starts (setImmediate, after microtasks), and a hit ends the run with error-complete
// instead of letting the run hang forever. A receiver parked on a channel reports ChannelDeadlock naming the channel; otherwise
// ScriptStalled (a promise that never fulfills).
globalThis.__checkStalled = function () {
  if (__settled || __pending.size > 0) return false;
  var waiting = [];
  for (var i = 0; i < __channels.length; i++) {
    var ch = __channels[i];
    var count = ch.waiters.length - ch.waitHead;
    if (count > 0) waiting.push(count + " on \"" + ch.label + "\"");
  }
  var err;
  if (waiting.length > 0) {
    err = new Error(
      "Deadlock: " + __parkedReceivers + " receiver(s) waiting (" + waiting.join(", ") +
        ") with no request in flight, so nothing can ever send again. Close each channel from the stage that produces into it (ch.close() in a finally) once its producers are done."
    );
    err.name = "ChannelDeadlock";
    err.code = "ChannelDeadlock";
  } else {
    err = new Error(
      "Stalled: the script is suspended with no request in flight and no channel receiver waiting, so nothing can ever resolve what it awaits (a promise that is never settled)."
    );
    err.name = "ScriptStalled";
    err.code = "ScriptStalled";
  }
  __complete(false, err);
  return true;
};

globalThis.__host.channel = __channel;
globalThis.__host.future = __future;
`;
