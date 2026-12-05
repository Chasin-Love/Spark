# Environment blueprint where Providers live

> This piece is the mental model for understanding Provider ownership, deployment and long-term boundaries; it is not a description of the current implementation, nor a construction scope this Provider refactor round must complete at once.

Provider design must apply simultaneously to local, SSH and future Cloud Environments. Logical roles describe each part's responsibility here; a role can run in-process, or be carried by a Host, Worker or remote service.

## Logical roles

```text
Entry
├─ Desktop App
├─ Prompt CLI
├─ TUI
└─ Web / Remote Client
        |
        v
Environment
├─ Provider Config and account facts
├─ Provider Registry
├─ Session and Agent execution
├─ Workspace file, command and Git capabilities
└─ Environment persistent data
        |
        v
Model Provider
```

Entry expresses user operations. Environment owns the actual config and execution facts. Across processes or networks, the Environment API transports part of the external capabilities; the Agent, Registry, file and other Services inside an Environment collaborate through in-process interfaces or dependency injection.

The Environment API is a deployment boundary and does not require every Service to become a standalone Server.

## Provider ownership

The Environment executing the Agent owns the Provider Config, account facts and Registry:

```text
Local Environment
└─ Local Provider facts / Registry

SSH Environment
└─ Remote Provider facts / Registry

Cloud Environment
└─ Cloud Provider facts / Registry
```

Desktop, Prompt CLI, TUI or Web are just different Entries. They view, select and execute models through the target Environment. An SSH Environment ultimately uses the remote's own Provider facts; the local App should not become the permanent fact source of remote Provider config.

## Provider domain boundary

The Provider domain receives these inputs:

```text
Spark Built-in Provider Config
Account Built-in Provider Config
Personal Provider Config
Spark Built-in Model Config Rules
Personal Model Config Rules
ModelSelection
request-time auth Service
Provider Adapter dependencies
```

It provides outward:

```text
Provider Registry View
Model selection / settings facades
Model creation
Model request execution
Usage / Trace identity
```

The Provider domain does not perceive whether config comes from JSON, a database, Host memory, RPC or a remote management service. Renderer, React, Electron, Session Runtime and concrete persistence implementations also do not become dependencies of the Provider core module.

## In-process reuse

`zcode-cli` is the physical package and executable, containing three Entry/run roles and the shared Core:

```text
zcode-cli package / executable
│
├─ Shared Core
│  └─ Agent, Submission, Registry, Model, Adapter
│
├─ Core Worker
│  └─ wraps Shared Core into a stdio protocol process
│
├─ Prompt CLI
│  └─ calls Shared Core in the current process
│
└─ TUI
   └─ calls Shared Core in the current process
```

Prompt CLI, TUI and Core Worker reuse the same Provider domain implementation. Prompt CLI and TUI can assemble local files, commands, network and Session Store in the current process; they need not start a Server just to call Core.

Window management, remote Workspace, operational sync and native platform integration are carried by the Host or dedicated Environment services, and need not be duplicated inside CLI/TUI.

## Current mapping of Desktop

The following only explains how the current Desktop processes carry the logical roles above:

```text
Renderer
    |
    | MessagePort / Service RPC
    v
Local Host
├─ Provider settings and account peripheral capabilities
├─ Workspace / Worker lifecycle
├─ idle task scheduling
└─ Remote connection
    |
    | stdio Agent Protocol
    v
Core Worker
├─ Shared Core
├─ Agent Loop
├─ Model / Adapter
└─ Session execution
```

The current App manages Core Workers per Workspace, isolating a Worker crash's impact on other Workspaces and the Host. This is a deployment and
stability policy, not a definition that the Provider domain must replicate its implementation per Workspace.

Host and Worker use the same Provider domain implementation, each constructing a Registry from its own Environment's facts. The full Registry
Snapshot has exited the formal fact chain; M4 also deleted the `turnRuntimeModel` / Runtime Overlay once used by idle tasks. The Host only provides
standard Selection and dynamic Request Auth with each single dispatch, no longer delivering Provider/Model static snapshots.

## SSH and Cloud deployment

```text
Desktop / Web Entry
        |
        | SSH / HTTP
        v
Remote Host Server
        |
        | local protocol / stdio / in-process
        v
Remote Core Worker
        |
        v
Shared Core
```

The Remote Host Server exposes cross-network capabilities, responsible for connection, auth and Worker lifecycle. The Remote Core Worker still uses the same Registry, ModelFactory, Model and Adapter interfaces as local.

High-frequency capabilities like files and commands can be deployed in different service clusters in the same data center as the Agent; whether cross-process is decided by deployment. Core depends on capability interfaces and does not write RPC shapes into Agent execution logic.

## Spark Built-in config release and Environment sync

The server atomically publishes the Spark Built-in Provider Config through the existing `/api/v1/client/configs.data.configs.zcodeBuiltin`
and the Spark Built-in Model Config Rules:

```text
Bundled / Remote Spark Built-in Release
├─ Provider Config
└─ Model Config Rules
        |
        | Environment owner fetch / cache
        v
Environment `<platform>/<appVersion>/<endpointKey>/active.json`(also serving as that Endpoint's LKG)
├─ Host Registry
└─ Core Worker Registry
```

Each Environment only caches its own Active; Desktop does not push local Built-in to Remote Environments. The Host is responsible for
remote refresh; Workers only consume the active file. Prompt CLI/TUI without a Host have their own Entry carry the same responsibility. When the service is temporarily
unavailable, keep using Bundled or LKG; versions are ordered by Release revision, and clients do not guess freshness by file time.

The Endpoint here is the Spark control-plane Origin currently configured for the Environment, not a model API Endpoint. Different Endpoints
use different Active/LKG and refresh-control directories, with no cross-Endpoint revision comparison or fallback.

This implementation does not unify other Client Config requests, and does not change Personal/Account Overlay, credentials or final server-side authorization.
Built-in release business-integrity gates, gray rollout and audit remain follow-up work of the release flow.

## Provider authority of Remote Environments

When Desktop connects to a remote Workspace, the Remote Environment still owns its Provider Config, Credential Store, Registry and ModelFactory. `desktop-attached` only expresses that Desktop can remotely operate that Environment, not that Desktop Environment's Provider Runtime extends to the remote:

```text
Desktop Entry
├─ show Remote Settings / Selection View
├─ submit ModelSelection
└─ control Remote Session
        |
        v
Remote Environment
├─ Remote Provider Config
├─ Remote Credential Store
├─ Remote Provider Registry
└─ Remote ModelFactory
```

Desktop does not inject the full Registry Snapshot, Runtime Model, Account Built-in Config or request credentials into the Remote Worker. The Remote Worker always creates Models from its owning Remote Environment's Registry.

How config and credentials reach the remote is an independent Provisioning product capability; it does not change runtime authority and is not in the scope of this Provider
Refactor or M4. The following only records the ownership boundaries that must be kept:

```text
step 1: the remote becomes the sole execution fact source
└─ delete the Desktop -> Remote Provider Runtime injection

step 2: the independent sync function keeps writing to the remote Store
Local Config / Credential
        |
        | Remote Environment-level automatic provisioning sync
        v
Remote Config / Credential Store
        |
        v
Remote Registry rebuilds itself

step 3: the App remotely operates remote settings and login
└─ call the Remote Settings / OAuth Service
```

Step 2 takes the Remote Environment as the sole sync unit: multiple Workspaces/windows share one
single-flight lane of Desktop Main; Main only coordinates identity, generation and online Hosts; the selected Window Host reads the Local Source live
and calls the Remote Target. Sync artifacts must first land in the Remote Environment's own config and credential boundary, then be published
by the Remote Source as changes. The sync chain does not directly construct Registries, Models or request Headers, and does not become an online dependency of every model
request. Even if sync temporarily stops, the remote keeps running on the last successfully written local facts.

Later editing remote config or initiating remote login directly in the App is likewise just a remote operation on Remote Environment Services. Credential exchange and persistence happen in the Remote Environment; Desktop does not treat its own Credential Store as the remote request auth source.

## Environment config sync

Environments can explicitly sync config. The target Environment writes the sync result into its own config boundary, and uses its own
Spark Built-in Config and Account Built-in Provider Config to re-form the Effective Provider:

```text
Environment A Personal Config
          |
          | explicit sync
          v
Environment B Provider Config Service
├─ Environment B Spark Built-in Config
├─ Environment B Account Built-in Provider Config
└─ synced Personal Config
          |
          v
Environment B Registry
```

The sync protocol also needs to define the target Environment, conflict, credential and managed-field policies. Sync can run continuously, but is only responsible for updating the target Environment's Store; Registry refresh and model execution still happen entirely inside the target Environment.

## Two kinds of state of Account Built-in Providers

```text
static selection facts
├─ Spark Built-in Provider Config
├─ Spark Built-in Model Config Rules
└─ Account Built-in Provider Config
   └─ enabled + Start account model members

dynamic request state
├─ login Token
├─ one-time security check / dynamic Header
├─ cache and refresh
└─ forced update after auth failure
```

The Registry uses the static selection facts to decide which Providers and Models currently exist. The dynamic request state is managed by a dedicated Service, provided when the Model/Adapter actually makes requests. Detailed boundaries in [`../registry/model-creation.md`](../registry/model-creation.md).

Start Plan, Individual Coding Plan and Team Plan each have a stable providerId, and share the Account Provider type and
execution infrastructure; the Provider Family is only for product grouping and does not replace providerId. Normal structured connection selection only enables one
matching Provider, so Model Selection only shows the current connection; Settings can show these fixed Providers and their enable/disable
state at the same time, without letting the same Provider morph between Individual and Team at runtime.
