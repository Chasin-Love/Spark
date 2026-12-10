import {
  resolveHighspeedProviderId,
  resolveHighspeedDrawProviderId,
  highspeedDrawResponseSchema,
  HIGHSPEED_CARD_EXPIRED_PROVIDER_ERROR_CODE,
  type HighspeedCardApi,
  type HighspeedCardUsage,
  type HighspeedCardSnapshot,
  type HighspeedDrawRequest,
  type HighspeedDrawResponse,
  type HighspeedPrepareFallbackReason,
  type HighspeedPrepareTurnParams,
  type HighspeedPrepareTurnResult,
  type HighspeedServiceSnapshot,
  type HighspeedTurnExecution,
  type ModelSelection,
} from "@spark/shared";
import type { IHighspeedCardService } from "#src/highspeed/highspeedCard.js";

export { createHighspeedHttpTransport } from "./highspeedHttpTransport.js";

export interface HighspeedServiceTransport {
  draw(
    request: HighspeedDrawRequest,
    headers?: Record<string, string>,
  ): Promise<HighspeedDrawResponse>;
  healthy(cardId: string, headers?: Record<string, string>): Promise<HighspeedCardUsage>;
}

/**
 * Dynamic authentication material for accelerated inference. Acceleration goes through the /api/v1/highspeed/ gateway, sharing the same Coding Plan
 * dual-JWT contract as draw: the spark JWT identifies the session identity, and the Coding Plan business JWT + Team identity headers verify plan entitlement.
 * These fields must come from the same selected connection resolution, and splicing across Families is forbidden
 * (a ZAI JWT with a BigModel key is only rejected by the server when it hands out a number).
 */
export interface HighspeedInferenceAuth {
  accountScope?: string;
  ownerKey?: string;
  forgeJwt: string;
  family: "zai" | "bigmodel";
  codingPlanAuthorization: string;
  targetType: "PERSONAL" | "TEAM";
  organizationId?: string;
  projectId?: string;
}

export interface HighspeedCardServiceOptions {
  transport: HighspeedServiceTransport;
  resolveHealthyIdentity?: () => Promise<{
    ownerKey: string;
    sessionScope: string;
    forgeJwt: string;
  } | null>;
  now?: () => number;
  wait?: (milliseconds: number) => Promise<void>;
  /**
   * Dynamic authentication material for accelerated inference. Acceleration cards are split by account Family and never silently migrate across Families; it must reuse
   * the same selected connection resolution as draw. The default fixture serves only local tests.
   */
  resolveInferenceAuth?: () => Promise<HighspeedInferenceAuth>;
  /** A Mock draw only verifies business state; the message still goes through the session's current ordinary inference route. */
  inferenceMode?: "highspeed" | "session-default";
  /** draw is open only to Coding Plan users; absent is treated as supported, keeping mock and existing test semantics. */
  resolveCodingPlanSupported?: () => Promise<boolean>;
  /**
   * The session model must belong to the model catalog of the selected Coding Plan Provider before a new draw may start (spec section 3 rule 14);
   * absent is treated as covered, keeping mock and existing test semantics. A judgment exception counts as not passed, to avoid a stale combination hitting the draw endpoint.
   */
  resolveModelCovered?: (providerId: string, modelId: string) => Promise<boolean>;
}

const DEFAULT_WAIT_BUDGET_MS = 1000;

type SendBudgetOutcome<T> = { kind: "settled"; value: T } | { kind: "timeout" };
/** Races an await against this prepareTurn's send budget; when the budget runs out it only ends the wait and does not cancel the request. */
type SendBudget = <T>(task: Promise<T>) => Promise<SendBudgetOutcome<T>>;

/**
 * Coding Plan dual JWT + Team identity headers. draw and accelerated inference go through the same /api/v1/highspeed/ gateway, the same set of
 * authentication middleware: both must carry exactly the same Coding Plan credentials, and accelerated inference merely attaches the card ID in addition.
 */
export function buildHighspeedCodingPlanAuthHeaders(params: {
  forgeJwt: string;
  codingPlanAuthorization: string;
  targetType: "PERSONAL" | "TEAM";
  organizationId?: string;
  projectId?: string;
}): Record<string, string> {
  const forgeJwt = params.forgeJwt.trim();
  const codingPlanAuthorization = params.codingPlanAuthorization.trim();
  if (!forgeJwt) throw new Error("highspeed request requires forge jwt");
  if (!codingPlanAuthorization) throw new Error("highspeed request requires Coding Plan jwt");
  if (params.targetType === "TEAM" && (!params.organizationId || !params.projectId)) {
    throw new Error("highspeed team request requires organization and project");
  }
  return {
    Authorization: /^Bearer\s/i.test(forgeJwt) ? forgeJwt : `Bearer ${forgeJwt}`,
    // The endpoint contract requires the Bearer prefix; the credential store may hold a bare token, so it is normalized uniformly here.
    "X-Bigmodel-Authorization": /^Bearer\s/i.test(codingPlanAuthorization)
      ? codingPlanAuthorization
      : `Bearer ${codingPlanAuthorization}`,
    "Bigmodel-Target-Type": params.targetType,
    ...(params.targetType === "TEAM"
      ? {
          "Bigmodel-Organization": params.organizationId!,
          "Bigmodel-Project": params.projectId!,
        }
      : {}),
  };
}

function toSnapshot(card: HighspeedCardApi): HighspeedCardSnapshot {
  return {
    cardId: card.card_id,
    taskId: card.task_id,
    provider: card.provider,
    model: card.model,
    issuedAt: card.issued_at,
    expiresAt: card.expires_at,
  };
}

/**
 * Builds the selection and dynamic authentication material for one accelerated execution. Static facts such as Endpoint, API shape and model capabilities are
 * provided by Spark Built-in Provider Config; sending provider definitions down with each individual send is forbidden.
 */
export function buildHighspeedTurnExecution(params: {
  card: HighspeedCardSnapshot;
  auth: HighspeedInferenceAuth;
  /**
   * The submitted selection at draw time (the session's original model + thinking level). Acceleration only swaps the endpoint and not the model; the execution selection keeps its level,
   * otherwise the CLI Registry rejects this turn for lacking a level; it is also the fallback target for degradation and must be sent along with selectionFallback.
   */
  sessionSelection: ModelSelection;
}): HighspeedTurnExecution {
  const providerId = resolveHighspeedProviderId(params.auth.family);
  const reasoningLevel = params.sessionSelection.options?.reasoningLevel;
  return {
    modelSelection: {
      providerId,
      // The card echoes the model submitted at request time: acceleration comes from swapping the endpoint, not the model.
      modelId: params.card.model,
      // An execution-scoped selection must be complete: carry the session level, otherwise the CLI Registry rejects this turn for lacking a level.
      ...(reasoningLevel ? { options: { reasoningLevel } } : {}),
    },
    requestAuth: {
      // Anthropic-compatible clients send x-api-key; the server still decides by Authorization, the Coding Plan dual JWT and the card ID.
      apiKey: params.auth.forgeJwt,
      headers: {
        // Bug cause: accelerated inference used to send only the spark JWT + card ID, yet it goes through the same highspeed gateway and the same
        // authentication middleware as draw; lacking the Coding Plan dual JWT + Team identity headers, the gateway cannot verify plan entitlement and returns
        // 401 auth_failed. Here we reuse exactly the same Coding Plan headers as draw, and then attach this execution's card ID.
        ...buildHighspeedCodingPlanAuthHeaders({
          forgeJwt: params.auth.forgeJwt,
          codingPlanAuthorization: params.auth.codingPlanAuthorization,
          targetType: params.auth.targetType,
          ...(params.auth.organizationId ? { organizationId: params.auth.organizationId } : {}),
          ...(params.auth.projectId ? { projectId: params.auth.projectId } : {}),
        }),
        "X-Highspeed-Card-ID": params.card.cardId,
      },
    },
    // Any failure of an accelerated request falls back to the session model to finish this turn (spec section 2.2): rules match in order, and card expiry (3402) gives its own
    // reason so the Renderer can show a distinct hint; the catch-all rule carries no error code and covers authentication, rate limiting, 5xx, network, timeout and stream interruption.
    // The CLI matches only by declaration and never interprets error codes itself; an execution handle carrying this declaration gets 0 retries at the adapter layer and falls back on the first failure.
    selectionFallback: {
      providerId,
      rules: [
        {
          reason: "highspeed_card_expired",
          providerErrorCode: HIGHSPEED_CARD_EXPIRED_PROVIDER_ERROR_CODE,
        },
        { reason: "highspeed_request_failed" },
      ],
      // Bug root cause: the fallback target used to depend only on the session's resident selection in CLI memory. If a cold resume after a desktop restart landed in the window where the Registry was just ready
      // but account entitlement was not yet resolved, the persisted selection failed validation and was not bound; sending only accelerated turns afterwards would never bind it either, and when the card expired (3402)
      // the degradation was silently skipped, so the whole turn failed with a "highspeed card is invalid" error popup. The initiator knows the original model explicitly here,
      // and must send it down with the declaration as the fallback target (spec section 2.2), no longer betting on runtime state.
      target: structuredClone(params.sessionSelection),
    },
  };
}

export class HighspeedCardService implements IHighspeedCardService {
  private readonly transport: HighspeedServiceTransport;
  private readonly now: () => number;
  private readonly wait: (milliseconds: number) => Promise<void>;
  readonly #resolveInferenceAuth: () => Promise<HighspeedInferenceAuth>;
  private readonly inferenceMode: "highspeed" | "session-default";
  private readonly resolveCodingPlanSupported: () => Promise<boolean>;
  readonly #resolveHealthyIdentity: NonNullable<
    HighspeedCardServiceOptions["resolveHealthyIdentity"]
  >;
  private readonly resolveModelCovered: (providerId: string, modelId: string) => Promise<boolean>;
  private card: HighspeedCardSnapshot | null = null;
  private nextDrawAt: number | null = null;
  private credentialScope: string | null = null;
  private inFlightDraw: Promise<HighspeedDrawResponse | null> | null = null;

  constructor(options: HighspeedCardServiceOptions) {
    this.transport = options.transport;
    this.#resolveHealthyIdentity = options.resolveHealthyIdentity ?? (async () => null);
    this.now = options.now ?? Date.now;
    this.wait =
      options.wait ??
      ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.#resolveInferenceAuth =
      options.resolveInferenceAuth ??
      (async () => ({
        forgeJwt: "mock-forge-jwt",
        family: "zai",
        codingPlanAuthorization: "mock-coding-plan-jwt",
        targetType: "PERSONAL",
      }));
    this.inferenceMode = options.inferenceMode ?? "highspeed";
    this.resolveCodingPlanSupported = options.resolveCodingPlanSupported ?? (async () => true);
    this.resolveModelCovered = options.resolveModelCovered ?? (async () => true);
  }

  async prepareTurn(params: HighspeedPrepareTurnParams): Promise<HighspeedPrepareTurnResult> {
    // Bug cause: a scheduled task is a background input turn and should not take part in drawing cards initiated by user-facing sends; the gate must look only at
    // this turn's automationId and must not read the sticky cronAutomationId on the Task, otherwise manual input in the same session would also lose acceleration.
    if (params.automationId?.trim()) {
      return { kind: "fallback", reason: "automation", nextDrawAt: this.nextDrawAt };
    }

    const now = this.now();
    this.expireCard(now);
    // Bug root cause: the 1s budget used to wrap only the draw wait, while the gate decision (the model catalog waits for Provider Runtime initialization) and
    // the acceleration authentication resolution were each awaited separately outside the budget; when the Registry was not ready or credential resolution hung, the send was suspended indefinitely.
    // The budget counts from entering prepareTurn, and all awaits share the same deadline (spec section 3 rule 12).
    const withinBudget = this.createSendBudget(now, params.waitBudgetMs ?? DEFAULT_WAIT_BUDGET_MS);

    // The card and the cooldown both belong to the draw identity. Re-login to the same account also changes the scope, and must not inherit the previous session's state.
    if (this.credentialScope !== null && this.inferenceMode === "highspeed") {
      const scope = this.credentialScope;
      const auth = await withinBudget(this.#resolveInferenceAuth());
      if (auth.kind === "timeout") {
        return { kind: "fallback", reason: "draw-timeout", nextDrawAt: this.nextDrawAt };
      }
      if (scope !== this.authScope(auth.value)) {
        if (this.credentialScope === scope) this.clearCredentialState();
        return { kind: "fallback", reason: "unavailable", nextDrawAt: this.nextDrawAt };
      }
    }
    if (this.card) {
      return this.prepareWithCard(this.card, params, withinBudget);
    }
    if (this.nextDrawAt !== null && now < this.nextDrawAt) {
      return { kind: "fallback", reason: "cooldown", nextDrawAt: this.nextDrawAt };
    }

    // The provider contract of the draw body is the Coding Plan builtin identity in the server allowlist,
    // （builtin:zai-coding-plan / builtin:bigmodel-coding-plan）；Start/Off-Peak/API Key/
    // a custom Provider cannot be resolved to an allowlist value, so degrade directly rather than issue a request the server is bound to reject.
    // Regression constraint: it is forbidden to pass the session-selected full providerId (such as account:bigmodel-team-coding-plan)
    // or the account Family (bigmodel) through into the body; both would be rejected by the allowlist with a 3001 parameter error.
    const drawProviderId = resolveHighspeedDrawProviderId(params.providerId);
    if (!drawProviderId) {
      return { kind: "fallback", reason: "unavailable", nextDrawAt: this.nextDrawAt };
    }

    // The gate only blocks new draws; an in-flight one is a request legitimately initiated earlier and is not affected by the gate.
    if (!this.inFlightDraw) {
      const gate = await withinBudget(this.checkDrawGates(params.providerId, params.model));
      // A gate exceeding the budget degrades as not ready (rule 14) and starts no draw; the decision itself is not canceled, and after completion the next round is warmed up.
      if (gate.kind === "timeout") {
        return { kind: "fallback", reason: "unavailable", nextDrawAt: this.nextDrawAt };
      }
      if (gate.value) {
        return { kind: "fallback", reason: gate.value, nextDrawAt: this.nextDrawAt };
      }
    }

    const draw = this.inFlightDraw ?? this.startDraw(params, drawProviderId);
    const outcome = await withinBudget(draw);
    if (outcome.kind === "timeout") {
      return { kind: "fallback", reason: "draw-timeout", nextDrawAt: this.nextDrawAt };
    }

    if (!outcome.value) {
      return { kind: "fallback", reason: "unavailable", nextDrawAt: this.nextDrawAt };
    }
    if (!this.card) {
      return { kind: "fallback", reason: "draw-miss", nextDrawAt: this.nextDrawAt };
    }
    return this.prepareWithCard(this.card, params, withinBudget);
  }

  async getSnapshot(): Promise<HighspeedServiceSnapshot> {
    this.expireCard(this.now());
    return {
      card: this.card,
      nextDrawAt: this.nextDrawAt,
      drawing: this.inFlightDraw !== null,
    };
  }

  async invalidateCard(cardId: string): Promise<boolean> {
    this.expireCard(this.now());
    if (this.card?.cardId !== cardId) return false;
    // Bug root cause: when creation finds the acceleration Provider has been removed from the Registry, the card stayed in the service and the Renderer kept
    // locking the model picker. Invalidate the current card by the cardId carried in the event; an old event must not wrongly delete a new card drawn afterwards; cooldown time is unchanged.
    this.card = null;
    return true;
  }

  async getCurrentOwnerKey(): Promise<string | null> {
    return (await this.#resolveHealthyIdentity())?.ownerKey ?? null;
  }

  async healthy(cardId: string, ownerKey?: string): Promise<HighspeedCardUsage | null> {
    // An old card cannot be claimed by the current login; the request uses only the atomic primary identity snapshot with consistent ownership.
    if (!ownerKey) return null;
    const identity = await this.#resolveHealthyIdentity();
    if (!identity || identity.ownerKey !== ownerKey) return null;
    const usage = await this.transport.healthy(cardId, {
      Authorization: `Bearer ${identity.forgeJwt.replace(/^Bearer\s+/i, "")}`,
    });
    const current = await this.#resolveHealthyIdentity();
    return current?.sessionScope === identity.sessionScope && usage.cardId === cardId
      ? usage
      : null;
  }

  /**
   * Gate for a new draw: rule 14 model catalog and rule 11 Coding Plan support, judged in order, returning the fallback reason,
   * and null when everything passes. A judgment exception counts as not passed; card, cooldown and in-flight state are unchanged.
   * A stale (coding-plan provider, retired model) combination restored from a session would pass the provider allowlist as usual,
   * so it must be stopped by the model catalog, avoiding an invalid combination or invalid credentials hitting the draw endpoint.
   */
  private async checkDrawGates(
    providerId: string,
    modelId: string,
  ): Promise<Extract<HighspeedPrepareFallbackReason, "unavailable" | "no-coding-plan"> | null> {
    if (!(await this.isModelCovered(providerId, modelId))) return "unavailable";
    if (!(await this.isCodingPlanSupported())) return "no-coding-plan";
    return null;
  }

  /**
   * The deadline is fixed on entering prepareTurn; the timer is created lazily on demand and only once, and later awaits reuse it,
   * while synchronous degradation paths such as automation / cooldown / outside the allowlist register no timer.
   */
  private createSendBudget(startedAt: number, budgetMs: number): SendBudget {
    const deadline = startedAt + budgetMs;
    let expired: Promise<{ kind: "timeout" }> | null = null;
    return <T>(task: Promise<T>) => {
      expired ??= this.wait(Math.max(0, deadline - this.now())).then(() => ({
        kind: "timeout" as const,
      }));
      return Promise.race([task.then((value) => ({ kind: "settled" as const, value })), expired]);
    };
  }

  private async isCodingPlanSupported(): Promise<boolean> {
    try {
      return await this.resolveCodingPlanSupported();
    } catch {
      return false;
    }
  }

  private async isModelCovered(providerId: string, modelId: string): Promise<boolean> {
    try {
      return await this.resolveModelCovered(providerId, modelId);
    } catch {
      return false;
    }
  }

  private authScope(auth: HighspeedInferenceAuth): string {
    // Kept only in Host memory; the accountScope containing the session revision makes a re-login to the same account with the same JWT distinguishable.
    return JSON.stringify([
      auth.accountScope,
      auth.forgeJwt,
      auth.family,
      auth.codingPlanAuthorization,
      auth.targetType,
      auth.organizationId,
      auth.projectId,
    ]);
  }

  private clearCredentialState(): void {
    this.card = null;
    this.nextDrawAt = null;
    this.credentialScope = null;
  }

  private startDraw(
    params: HighspeedPrepareTurnParams,
    drawProviderId: string,
  ): Promise<HighspeedDrawResponse | null> {
    const draw = (async () => {
      const auth = this.inferenceMode === "highspeed" ? await this.#resolveInferenceAuth() : null;
      const scope = auth ? this.authScope(auth) : null;
      const ownerKey = auth?.ownerKey ?? (await this.#resolveHealthyIdentity())?.ownerKey;
      const response = await this.transport.draw(
        { task_id: params.taskId, provider: drawProviderId, model: params.model },
        auth ? buildHighspeedCodingPlanAuthHeaders(auth) : undefined,
      );
      // Reason: a late response from an old account used to be written unconditionally, after which the new account's authentication was spliced with the old card.
      // The request and cache are bound to the same identity; verify before committing the response, and an invalidated response does not change the current card or cooldown.
      if (scope !== null && scope !== this.authScope(await this.#resolveInferenceAuth()))
        return null;
      this.applyDrawResponse(response, scope, ownerKey);
      return response;
    })().finally(() => {
      if (this.inFlightDraw === draw) this.inFlightDraw = null;
    });
    this.inFlightDraw = draw;
    return draw;
  }

  private applyDrawResponse(
    response: HighspeedDrawResponse,
    scope: string | null,
    ownerKey?: string,
  ): void {
    const parsed = highspeedDrawResponseSchema.parse(response);
    this.nextDrawAt = parsed.data.next_draw_at;
    this.card = parsed.data.card
      ? { ...toSnapshot(parsed.data.card), ...(ownerKey ? { ownerKey } : {}) }
      : null;
    this.credentialScope = scope;
    this.expireCard(this.now());
  }

  private expireCard(now: number): void {
    if (this.card && this.card.expiresAt <= now) this.card = null;
  }

  private async prepareWithCard(
    card: HighspeedCardSnapshot,
    params: Pick<HighspeedPrepareTurnParams, "taskId" | "providerId" | "model" | "reasoningLevel">,
    withinBudget: SendBudget,
  ): Promise<HighspeedPrepareTurnResult> {
    if (card.taskId !== params.taskId) {
      return { kind: "fallback", reason: "foreign-card", card, nextDrawAt: this.nextDrawAt };
    }
    if (this.inferenceMode === "session-default") {
      return {
        kind: "accelerated",
        card,
        nextDrawAt: this.nextDrawAt ?? card.expiresAt,
      };
    }
    const auth = await withinBudget(this.#resolveInferenceAuth());
    // Authentication resolution exceeding the budget: this turn sends normally, reusing the draw-timeout semantics ("card not ready within budget");
    // the card is kept and returned with the result, and once authentication is ready on the next round, acceleration is reused directly.
    if (auth.kind === "timeout") {
      return { kind: "fallback", reason: "draw-timeout", card, nextDrawAt: this.nextDrawAt };
    }
    if (this.credentialScope !== this.authScope(auth.value) || this.card !== card) {
      if (this.card === card) this.clearCredentialState();
      return { kind: "fallback", reason: "unavailable", nextDrawAt: this.nextDrawAt };
    }
    // The fallback target is the session selection submitted this time (provider / model / level): it is unrelated to the card and does not depend on CLI runtime state either.
    const sessionSelection: ModelSelection = {
      providerId: params.providerId,
      modelId: params.model,
      ...(params.reasoningLevel ? { options: { reasoningLevel: params.reasoningLevel } } : {}),
    };
    return {
      kind: "accelerated",
      card,
      nextDrawAt: this.nextDrawAt ?? card.expiresAt,
      execution: buildHighspeedTurnExecution({ card, auth: auth.value, sessionSelection }),
    };
  }
}
