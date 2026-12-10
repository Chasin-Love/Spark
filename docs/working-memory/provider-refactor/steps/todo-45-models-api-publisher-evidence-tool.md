# Todo 45: Models API Publisher Evidence Tool

> Status: pending; real catalog correction is blocked on access credentials
>
> Date: 2026-08-28
>
> Source: Built-in model fact re-review after Todo 41/43 completion

## 0. Task Positioning

Provide Built-in Provider Config maintainers with a pre-release evidence tool. Per the official Provider config's
`Endpoint + API Schema`, combined with access material supplied at execution time, the tool calls the vendor Models API, generating a diff report between the models visible to the current access material and
`builtinModelIds`.

```text
Spark Built-in Provider Config
        |
        | Endpoint + API Schema + builtinModelIds
        v
Publisher Models API Inspector <--- execution-time access material
        |
        v
Live model catalog / recorded Fixture
        |
        v
Structured diff report
        |
        v
Publisher manually reviews and modifies Built-in Config
```

It is a publisher maintenance tool, not the client Runtime, Registry, Config Source or a fourth Config Overlay layer. The tool only reports by default,
and must not auto-rewrite `zcode-builtin.json`.

## 1. Placement and Boundaries

The reusable implementation goes in:

```text
packages/provider-node/src/publisher/model-discovery/
```

It may reuse the official Built-in Release Parser, Provider Schema and Node networking capability, but must not be exported from the
`@spark/provider-node` public root entry, to keep the app runtime from depending on the publishing tool.

The thin command entry goes in:

```text
scripts/provider/inspect-builtin-models.mjs
```

The command entry only handles arguments, access material input and report output; protocol requests, response parsing and diff computation must be testable implementations. The recommended command name expresses
"collect and check evidence", not using a generic `validate` that would imply full business validation:

```bash
pnpm provider:inspect-models --provider minimax
```

## 2. Evidence Modes

The tool should support three explicit modes:

1. `live`: call the Models API with real access material, forming live evidence tagged with time, Endpoint, Schema and Provider identity;
2. `fixture`: read redacted, reviewed response Fixtures, verifying protocol parsing and the diff algorithm;
3. `static`: only check static facts like Built-in members and Rule resolution via the official Parser, without network access.

Reports of different modes must explicitly label the evidence level. Doc examples, Fixtures and live responses cannot be mixed as the same kind of "verified".

## 3. Credentials and Security Boundaries

Most vendor Models APIs need an API Key, OAuth Token or account access material. Without access material you can usually only get
`401/403`, which cannot prove the model set currently truly visible at that Endpoint.

Access material is injected only at execution time:

- Prefer reading from environment variables or standard input;
- Forbidden to write into Built-in Config, Fixtures, diff reports or Git;
- Forbidden to pass plaintext via ordinary command-line arguments, avoiding shell history and process lists;
- Reports only record the credential type and an irreversible identifier, not the raw value;
- The same vendor's OpenAI-compatible and Anthropic-compatible Endpoints are requested and recorded separately, not extrapolating one from the other;
- Account-specific members like Start/Individual/Team continue to follow the Account product API and Account Overlay; the generic Models API
  does not replace the account entitlement API.

When the vendor has no Models API, the current Endpoint does not support catalog queries or the current access material lacks permission, the report must return an explicit
`unsupported`, `unauthorized` or `unavailable`, and must not guess the catalog.

## 4. Current Blocking Reasons

What is currently blocked is "comprehensively correcting Built-in Config with live interfaces", not the offline tool code itself:

1. The current working environment has no usable access material for each Built-in vendor;
2. The Models API returns the "catalog visible to the current access material"; different accounts, regions and plans may differ, and anonymous requests cannot substitute;
3. Each vendor's Models path, auth method and response capability fields are not uniform; each needs protocol adaptation and confirmation with real responses;
4. OpenAI-compatible responses usually only prove model identity, and cannot be used to correct unreturned capabilities like context, output limits and multimodality;
5. Before live evidence and manual review are obtained, the tool must not auto-modify release config.

So the current Built-in revision remains a "official-site and product fact correction version", and cannot claim live correction by all vendor Models APIs.
Unblocking live correction needs maintainers to provide usable test access material for the target vendors, or provide real redacted responses collected in a trusted environment.

## 5. Implementation Scope

- Define a unified discovery result, evidence metadata and error classification;
- Implement OpenAI-compatible and Anthropic-compatible Models API adapters;
- Read Provider, Endpoint, Schema and `builtinModelIds` from the official Built-in Release;
- Generate reports of added, missing, common members, case differences and duplicate members;
- Support JSON and Markdown output;
- Fixtures must be redacted and carry source Endpoint, Schema, collection time and evidence status;
- One Provider's failure does not swallow other Providers' reports, but the process finally expresses incompleteness with a non-zero status;
- Do not directly enter app startup, Registry refresh, model selection or the ordinary model request chain;
- Do not auto-write Config, and do not guess-map unknown capabilities returned by interfaces into Model Rules.

## 6. Testing and Completion Criteria

- Use Fixtures to cover OpenAI-compatible, Anthropic-compatible, unauthorized, unsupported, malformed responses and pagination;
- Use the real Domain Parser to read the Built-in Release, not copying Provider/Model Schema;
- Prove the report never contains the input secret values;
- Prove model catalog diffs are compared only by Provider identity, Endpoint and Schema, not merging across Providers;
- Obtain real redacted evidence for at least one OpenAI-compatible and one Anthropic-compatible Endpoint;
- Generate and manually review reports for all Built-in Providers that have a Models API and for which access material was provided;
- Providers without access material or without a Models API explicitly keep the evidence gap, not disguised as passing;
- Pass related unit tests, `pnpm typecheck`, `pnpm lint`, and commit with a Conventional Commit.

## 7. Relationship to the Historical Release Gate Discussion

This Todo only solves "live model catalog evidence collection and diff reporting". The deprecated Todo 19 once discussed a larger Built-in Release business integrity
release gate, including release responsibility, static integrity, mis-release/rollback, CI admission and the client minimum defense line.

If a release gate is re-established in the future, Todo 45's report can serve as evidence input, but Todo 45 itself will not be upgraded into a mandatory release gate.
