/**
 * Driver-side resolution and persistence of the actor model surface. See dynamic-workflow/docs/execution-engine.md.
 * 「Subagent model (resolved model pin)」。
 *
 * Since 2026-09-11 a persona has no model level (docs/dynamic-workflow/authoring.md), so
 * only two layers remain here:
 *   1. `workflowActorModelPolicy` - the journal pin -> AgentRuntimeConfig model-surface slice (pure function);
 *   2. `journalActorResolvedModel` - the actually used model -> the dwf_actor record (read-modify-write, never overwriting the whole row).
 *
 * Why a standalone file instead of merging into dynamic-workflow-run-service.test.ts: that suite imports
 * `@spark/core` (the real AgentRuntime) at runtime, which the current repo environment stalls on `@spark/cua`. These two layers
 * depend only on types, so they run alone - and they happen to be the only branching logic of this feature.
 */

import { describe, expect, it } from "vitest";
import type { ModelSelection } from "@spark/contracts";
import { InMemoryJournalStore } from "@spark/dynamic-workflow";
import {
  WorkflowActorModelUnboundError,
  WorkflowActorPinnedModelError,
  resolveActorPersonaModel,
  workflowActorModelPolicy,
} from "../src/app/workflow-actor-model.js";
import { workflowActorToolPolicy } from "../src/app/workflow-actor-tools.js";
import {
  journalActorResolvedModel,
  pinnedActorModel,
} from "../src/app/dynamic-workflow-run-launch.js";

function selection(providerId: string, modelId: string): ModelSelection {
  return { providerId, modelId };
}

const PARENT = selection("anthropic", "sonnet");
const OTHER = selection("anthropic", "haiku");
/** A run-level selection with a level: the `$level` of `subagent_model` is part of the selection and must never drop in the policy. */
const RUN_CHOICE: ModelSelection = {
  providerId: "zhipu",
  modelId: "glm-5.3-flash",
  options: { reasoningLevel: "high" },
};

describe("workflowActorModelPolicy", () => {
  it("overrides nothing without a pin: the child inherits the parent session's current model", () => {
    // An empty slice means "no override": fallback is done by the child runtime baseline (the parent-session current model); no
    // branch needed here - a persona no longer has any member that changes the model.
    expect(workflowActorModelPolicy({ parentSelection: PARENT }).configOverrides).toEqual({});
  });

  it("works without a parent selection at all (parent session not yet bound to a model)", () => {
    expect(workflowActorModelPolicy({}).configOverrides).toEqual({});
  });

  it("shares no config keys with the tool policy", () => {
    // create-app expands the two policies into **the same** configOverrides object. Once the keys intersect, the later expansion
    // silently eats the earlier one - an actor quietly losing its tool level or model pin.
    const model = workflowActorModelPolicy({ parentSelection: PARENT }, "anthropic/haiku");
    const overlap = Object.keys(workflowActorToolPolicy()).filter(
      (key) => key in model.configOverrides,
    );
    expect(overlap).toEqual([]);
  });
});

// ---- the subagent model of this run (docs/dynamic-workflow/launch.md) ------------------------------
// Priority: this-run subagentModel > resume pin > parent-session current model. Omission means inheritance, an explicit value means replacement:
// the pin only guards the **implicit default** (the "last actually run model" when there is no run selection); with a run selection present it has no say.
describe("workflowActorModelPolicy (run-level subagent model)", () => {
  it("no pin + a run selection: overrides with the whole selection, reasoning level included", () => {
    // Discriminator case: a by-identity override would silently drop `$high`, and the level is exactly the half the user said out loud.
    const policy = workflowActorModelPolicy({ parentSelection: PARENT, runSelection: RUN_CHOICE });
    expect(policy.configOverrides).toEqual({ modelSelection: RUN_CHOICE });
  });

  it("the run selection applies even when the parent session has no model of its own", () => {
    expect(workflowActorModelPolicy({ runSelection: RUN_CHOICE }).configOverrides).toEqual({
      modelSelection: RUN_CHOICE,
    });
  });

  it("a pin with the run selection's identity yields the run selection, not the pin", () => {
    // resume: the pin records the two identity segments (the journal stores only those two), the run selection carries the level. When both name the same model,
    // take the **more complete** one - otherwise a resume would silently degrade `$high` to the model default level.
    const policy = workflowActorModelPolicy(
      { parentSelection: PARENT, runSelection: RUN_CHOICE },
      "zhipu/glm-5.3-flash",
    );
    expect(policy.configOverrides).toEqual({ modelSelection: RUN_CHOICE });
  });

  it("the run selection wins over a differing pin (the amend asked for the switch)", () => {
    // Regression case (2026-09-17 testfield): the predecessor subagent ran on the pin, the user AmendWorkflow with
    // `subagent_model` switching to another model, and both the confirm window and tool output said "Subagents run on Z" - yet the driver
    // still built the session by the pin. The pin guards against **silent** model switching; an amend carrying `subagent_model` is exactly that
    // explicit, user-visible decision the pin has no right to overrule.
    const policy = workflowActorModelPolicy(
      { parentSelection: PARENT, runSelection: RUN_CHOICE },
      "openai/gpt-x",
    );
    expect(policy.configOverrides).toEqual({ modelSelection: RUN_CHOICE });
  });

  it("a pin equal to the parent model still yields the run selection", () => {
    // The incident prototype: the predecessor set no subagent_model, the subagent ran on the session model (pin = parent model), and amend gave
    // a new selection. With a run selection present, whatever the pin equals is irrelevant - it is the default only when there is no run selection.
    const policy = workflowActorModelPolicy(
      { parentSelection: PARENT, runSelection: RUN_CHOICE },
      "anthropic/sonnet",
    );
    expect(policy.configOverrides).toEqual({ modelSelection: RUN_CHOICE });
  });

  it("with a run selection a malformed pin is never parsed: the run selection applies, no throw", () => {
    // The pin is irrelevant before a run selection, so it is not even resolved - a loud failure on a malformed pin belongs only to the "no run selection,
    // answerable only by the pin" path (see the resume pin case below).
    const policy = workflowActorModelPolicy(
      { parentSelection: PARENT, runSelection: RUN_CHOICE },
      "haiku",
    );
    expect(policy.configOverrides).toEqual({ modelSelection: RUN_CHOICE });
  });
});

// docs/dynamic-workflow/authoring.md "Choosing a model per subagent": a persona-named model resolves through this-run
// binding table, ranked above the run selection and the pin.
describe("workflowActorModelPolicy (persona model)", () => {
  const ACTOR_CHOICE: ModelSelection = {
    providerId: "zhipu",
    modelId: "GLM-5.3",
    options: { reasoningLevel: "low" },
  };

  it("the persona's model wins over the run selection and a differing pin, whole", () => {
    expect(
      workflowActorModelPolicy(
        { parentSelection: PARENT, runSelection: RUN_CHOICE, actorSelection: ACTOR_CHOICE },
        "anthropic/haiku",
      ).configOverrides,
    ).toEqual({ modelSelection: ACTOR_CHOICE });
  });

  it("a malformed pin is never parsed when the persona names a model", () => {
    expect(() =>
      workflowActorModelPolicy({ actorSelection: ACTOR_CHOICE }, "no-provider-segment"),
    ).not.toThrow();
  });
});

describe("resolveActorPersonaModel", () => {
  const BINDINGS = { "GLM-5.3-Flash": "zhipu/GLM-5.3-Flash", "GLM-5.3$low": "zhipu/GLM-5.3$low" };

  it("looks the name up verbatim and returns the whole selection", () => {
    expect(resolveActorPersonaModel("GLM-5.3$low", BINDINGS)).toEqual({
      providerId: "zhipu",
      modelId: "GLM-5.3",
      options: { reasoningLevel: "low" },
    });
    expect(resolveActorPersonaModel("GLM-5.3-Flash", BINDINGS)).toEqual({
      providerId: "zhipu",
      modelId: "GLM-5.3-Flash",
    });
  });

  it("a persona without a model resolves to nothing (the run selection, pin or parent decide)", () => {
    expect(resolveActorPersonaModel(undefined, BINDINGS)).toBeUndefined();
    expect(resolveActorPersonaModel(undefined, undefined)).toBeUndefined();
  });

  it("an unbound name fails loudly, naming it and what the run did bind", () => {
    // Only a type assertion bypassing 9010 reaches here; quietly falling back to the run model means running a model nobody approved.
    expect(() => resolveActorPersonaModel("glm-5.3-flash", BINDINGS)).toThrow(
      WorkflowActorModelUnboundError,
    );
    expect(() => resolveActorPersonaModel("x", undefined)).toThrow(/the script named no models/);
    expect(() => resolveActorPersonaModel("x", BINDINGS)).toThrow(
      /"GLM-5.3-Flash", "GLM-5.3\$low"/,
    );
  });
});

describe("workflowActorModelPolicy (resume pin)", () => {
  // The pin is the persisted half of the persona freeze invariant: with no run selection, the actor resume rebuilds must run on
  // the last actually run model, not on whichever model the parent session has drifted to by now.

  it("pin equal to the current parent model overrides nothing", () => {
    // No-override is the stronger statement: the child runtime baseline inherits even the reasoning option; a by-identity override would swap
    // the option for an equivalent missing options.
    const policy = workflowActorModelPolicy({ parentSelection: PARENT }, "anthropic/sonnet");
    expect(policy.configOverrides).toEqual({});
  });

  it("pin comparison ignores the parent's reasoning options (identity is provider/model)", () => {
    const policy = workflowActorModelPolicy(
      { parentSelection: { ...PARENT, options: { reasoningLevel: "high" } } },
      "anthropic/sonnet",
    );
    expect(policy.configOverrides).toEqual({});
  });

  it("pins a model that is not the current parent model (no run selection: the pin is the default)", () => {
    // Discriminator case: the parent session switched its main model between two runs. Without the pin, this actor would quietly move to the new model -
    // exactly the silent identity change the pin guards against.
    const policy = workflowActorModelPolicy({ parentSelection: PARENT }, "openai/gpt-x");
    expect(policy.configOverrides.modelSelection).toEqual({
      providerId: "openai",
      modelId: "gpt-x",
    });
    expect(workflowActorModelPolicy({}, "anthropic/haiku").configOverrides).toEqual({
      modelSelection: OTHER,
    });
  });

  it("a malformed pin fails loudly instead of falling back to the parent model", () => {
    // A pin missing the provider segment is not a format this machine wrote: filling it with the parent-session provider equals guessing a new identity.
    // Rather fail loudly (the v1 pin-miss policy) than silently fall back.
    expect(() => workflowActorModelPolicy({ parentSelection: PARENT }, "haiku")).toThrow(
      WorkflowActorPinnedModelError,
    );
  });
});

describe("pinnedActorModel", () => {
  const RUN = "dwfrun-pin";
  const ACTOR = { siteId: "actor#1", ordinal: 1 };

  it("returns the journaled resolvedModel when a previous run recorded one", () => {
    const journal = new InMemoryJournalStore();
    journal.createRun({
      runId: RUN,
      caps: { maxConcurrency: 16 },
      spentTokens: 0,
      status: "running",
    });
    journal.putActor({
      runId: RUN,
      siteId: ACTOR.siteId,
      ordinal: ACTOR.ordinal,
      persona: { name: "judge" },
      resolvedModel: "anthropic/haiku",
    });
    expect(pinnedActorModel({ actor: ACTOR, journal, runId: RUN })).toBe("anthropic/haiku");
  });

  it("is undefined for a fresh actor record and for a missing record", () => {
    const journal = new InMemoryJournalStore();
    journal.createRun({
      runId: RUN,
      caps: { maxConcurrency: 16 },
      spentTokens: 0,
      status: "running",
    });
    // A brand-new run: the engine just landed the persona and the host has not built the session - the runtime factory must read absence at this moment.
    journal.putActor({
      runId: RUN,
      siteId: ACTOR.siteId,
      ordinal: ACTOR.ordinal,
      persona: { name: "judge" },
    });
    expect(pinnedActorModel({ actor: ACTOR, journal, runId: RUN })).toBeUndefined();
    expect(
      pinnedActorModel({ actor: { siteId: "actor#9", ordinal: 1 }, journal, runId: RUN }),
    ).toBeUndefined();
  });
});

describe("journalActorResolvedModel", () => {
  const RUN = "dwfrun-1";
  const ACTOR = { siteId: "actor#1", ordinal: 1 };

  function journalWithActor() {
    const journal = new InMemoryJournalStore();
    journal.createRun({
      runId: RUN,
      caps: { maxConcurrency: 16 },
      spentTokens: 0,
      status: "running",
    });
    // The record the engine lands synchronously at createActor: persona frozen, no model record yet.
    journal.putActor({
      runId: RUN,
      siteId: ACTOR.siteId,
      ordinal: ACTOR.ordinal,
      name: "judge",
      persona: { name: "judge" },
    });
    return journal;
  }

  it("records the model the runtime actually got, without touching the frozen persona", () => {
    const journal = journalWithActor();
    journalActorResolvedModel({ actor: ACTOR, journal, selection: OTHER, runId: RUN });

    expect(journal.getActor(RUN, ACTOR.siteId, ACTOR.ordinal)).toEqual({
      runId: RUN,
      siteId: ACTOR.siteId,
      ordinal: ACTOR.ordinal,
      name: "judge",
      persona: { name: "judge" },
      resolvedModel: "anthropic/haiku",
    });
  });

  it("records the parent model verbatim on the no-override path", () => {
    // "No override" in the record is not blank but the parent model itself - the run cost thus auditable, and resume can tell
    // which model it actually ran on last time.
    const journal = journalWithActor();
    journalActorResolvedModel({ actor: ACTOR, journal, selection: PARENT, runId: RUN });

    expect(journal.getActor(RUN, ACTOR.siteId, ACTOR.ordinal)?.resolvedModel).toBe(
      "anthropic/sonnet",
    );
  });

  it("keeps a sessionId written earlier by the driver", () => {
    // putActor replaces the whole record, and this record has two driver-side authors (the session id and the model record).
    const journal = journalWithActor();
    const existing = journal.getActor(RUN, ACTOR.siteId, ACTOR.ordinal)!;
    journal.putActor({ ...existing, sessionId: "ses_actor" });
    journalActorResolvedModel({ actor: ACTOR, journal, selection: OTHER, runId: RUN });

    expect(journal.getActor(RUN, ACTOR.siteId, ACTOR.ordinal)).toMatchObject({
      sessionId: "ses_actor",
      resolvedModel: "anthropic/haiku",
      persona: { name: "judge" },
    });
  });
});
