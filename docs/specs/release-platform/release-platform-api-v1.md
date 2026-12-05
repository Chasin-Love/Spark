# Spark packaging platform API and contract v1

- Status: Proposed
- Version: `release-platform.v1`
- Date: 2026-08-18
- Scope: z-code build workers, packaging platform control plane, approval UI, release service

## 1. Goals and non-goals

The goal is to turn z-code into a replaceable build worker, and to make the packaging platform the sole state source of release candidates.

This contract does not prescribe the platform's use of PostgreSQL, queues, object storage or a specific Web framework; it only prescribes cross-system observable and retryable boundaries.

Non-goals: not changing the Electron auto-update protocol into a new client protocol; not requiring the first platform version to take over release-it's version computation; not allowing workers to write the stable feed directly.

## 2. Resource model

### 2.1 ReleaseCandidate

The complete JSON Schema is at [`release-candidate.v1.schema.json`](./release-candidate.v1.schema.json). Key fields:

| Field | Semantics |
| --- | --- |
| `candidateId` | platform-generated immutable candidate identity, format `cand_...` |
| `source` | repository, full commit, SemVer version, optional ref |
| `state` | current state of the platform state machine |
| `platforms` | artifacts and base update metadata per OS/arch |
| `provenance` | builder, image, tool versions and signer |
| `createdAt` / `expiresAt` | candidate retention period |

The fact source of candidate artifacts is the `objectKey` and digest in object storage, not runner paths, GitLab artifact URLs or workspace shared directories.

### 2.2 NotesDraft and Approval

Notes are versioned independently of candidate artifacts:

```json
{
  "candidateId": "cand_01J...",
  "revision": "sha256:...",
  "locales": {
    "zh-CN": { "markdown": "# Release ..." },
    "en-US": { "markdown": "# Release ..." }
  },
  "status": "approved",
  "approvedBy": { "userId": "u_123", "displayName": "Reviewer" },
  "approvedAt": "2026-08-18T14:00:00Z"
}
```

`approvedBy` and `approvedAt` must be written by the platform from the current authenticated identity; the worker's self-report in the request body must not be trusted.

When notes are modified, a new `revision` must be generated; old revisions must not be overwritten in place.

`revision` is computed fixed as: first normalize each locale's Markdown to UTF-8, LF line endings and trimmed leading/trailing whitespace, then form an object in locale-key dictionary order, serialize with the RFC 8785 JSON Canonicalization Scheme, and finally compute SHA-256 hex in the format `sha256:<64-hex>`. This way different-language runtimes do not produce different revisions from JSON key order.

### 2.3 Publication

A release is one binding of candidate artifacts and an approval revision:

```json
{
  "publicationId": "pub_01J...",
  "candidateId": "cand_01J...",
  "notesRevision": "sha256:...",
  "channel": "gray",
  "state": "publishing"
}
```

The platform generates the final `latest.yml` containing `releaseNotesByLocale`, and only advances to `published` after writing the official object path; it must not generate per-locale update manifests.

## 3. State machine

```text
created -> building -> ready -> approval_pending -> approved -> publishing -> published
             |             |             |              |
             v             v             v              v
        build_failed    cancelled      rejected   publish_failed_retryable
```

State transition constraints:

| Current state | Allowed transitions | Trigger |
| --- | --- | --- |
| `created` | `building`, `cancelled` | platform scheduler |
| `building` | `ready`, `build_failed`, `cancelled` | build worker callback |
| `ready` | `approval_pending`, `cancelled` | platform |
| `approval_pending` | `approved`, `rejected` | approval API |
| `approved` | `publishing`, `cancelled` | platform |
| `publishing` | `published`, `publish_failed_retryable` | publisher |
| `publish_failed_retryable` | `publishing`, `cancelled` | retry API |

Repeated requests must return the current resource; candidates, release tasks or objects must not be created twice.

## 4. API

Base URL: `/v1`. All responses must include a `requestId`; write operations must support `Idempotency-Key`.

### 4.1 Create candidate

```http
POST /v1/release-candidates
Idempotency-Key: <client-generated-key>
Authorization: Bearer <service-token>
Content-Type: application/json
```

Request:

```json
{
  "source": {
    "repository": "z-code",
    "commit": "40-to-64-char-git-sha",
    "version": "3.8.0",
    "ref": "refs/tags/v3.8.0"
  },
  "targets": [
    { "os": "macos", "arch": "arm64" },
    { "os": "macos", "arch": "x64" },
    { "os": "windows", "arch": "x64" },
    { "os": "windows", "arch": "arm64" },
    { "os": "linux", "arch": "x64" },
    { "os": "linux", "arch": "arm64" }
  ]
}
```

On success returns `201` and the `ReleaseCandidate`. Retrying with the same `Idempotency-Key` returns the same `candidateId`.

### 4.2 Create build task

```http
POST /v1/release-candidates/{candidateId}/builds
Idempotency-Key: <candidateId>:<os>:<arch>:<attempt>
```

Request:

```json
{
  "platform": { "os": "windows", "arch": "x64" },
  "workerPool": "windows-signing",
  "constraints": { "signingRequired": true, "notarizationRequired": false }
}
```

Response `202`:

```json
{
  "buildId": "build_01J...",
  "candidateId": "cand_01J...",
  "state": "queued",
  "upload": {
    "manifestUploadUrl": "https://...",
    "artifactUploadPrefix": "candidates/cand_01J.../windows/x64/",
    "expiresAt": "2026-08-18T15:00:00Z"
  }
}
```

Artifacts are uploaded through pre-signed URLs/short-term credentials, not through the control plane's application server.

### 4.3 Complete build

```http
POST /v1/release-candidates/{candidateId}/builds/{buildId}/complete
Idempotency-Key: <buildId>:complete
```

The request body is the platform's manifest subset and provenance. The platform must check before accepting:

1. all `objectKey`s are under the candidate's prefix;
2. objects exist, sizes match, SHA-256/SHA-512 match;
3. platform/arch matches the build request;
4. the base update metadata's version, path and files digest match the artifact.

On success returns `200` and the build is `succeeded`; on validation failure returns `422`, and the candidate enters `build_failed` or stays retryable.

### 4.4 Submit notes draft

```http
POST /v1/release-candidates/{candidateId}/notes
Idempotency-Key: <candidateId>:notes:<revision>
```

Request:

```json
{
  "revision": "sha256:<canonical-localized-notes-json>",
  "locales": {
    "zh-CN": { "markdown": "# Release ..." },
    "en-US": { "markdown": "# Release ..." }
  }
}
```

After validating the revision, the platform creates a `notesDraftId` and sets the candidate to `approval_pending`. The same revision is idempotent.

### 4.5 Approve notes

```http
POST /v1/release-candidates/{candidateId}/approvals
Idempotency-Key: <candidateId>:approve:<revision>
If-Match: <candidate-etag>
```

Request:

```json
{
  "notesRevision": "sha256:...",
  "decision": "approve"
}
```

`decision` allows `approve` or `reject`. The approver is determined by the authenticated token; the approval interface does not accept a caller-supplied `approvedBy`.

### 4.6 Publish

```http
POST /v1/release-candidates/{candidateId}/publications
Idempotency-Key: <candidateId>:publish:<notesRevision>:<channel>
```

Request:

```json
{
  "notesRevision": "sha256:...",
  "channel": "gray"
}
```

Before entering `publishing`, the platform must confirm: the candidate is `approved`, the revision matches, all target platforms are `ready`, and there is no in-flight same-channel publication.

Returns `202` and a `publicationId`. The official YAML generation, upload and release API calls all belong to that publication; on failure it returns `publish_failed_retryable` and must not fall back to a rebuild.

### 4.7 Query and retry

```http
GET  /v1/release-candidates/{candidateId}
GET  /v1/release-candidates/{candidateId}/events
POST /v1/release-candidates/{candidateId}/retry
```

`retry` is only allowed against `build_failed` or `publish_failed_retryable`, and must produce a new attempt without modifying existing artifact digests.

## 5. Error contract

All 4xx/5xx return:

```json
{
  "error": {
    "code": "ARTIFACT_DIGEST_MISMATCH",
    "message": "artifact sha256 does not match object",
    "details": { "artifactId": "art_01J..." },
    "retryable": false,
    "requestId": "req_01J..."
  }
}
```

Minimum error codes:

- `INVALID_SCHEMA`
- `CANDIDATE_NOT_FOUND`
- `INVALID_STATE_TRANSITION`
- `IDEMPOTENCY_CONFLICT`
- `ARTIFACT_NOT_FOUND`
- `ARTIFACT_DIGEST_MISMATCH`
- `UPDATE_METADATA_MISMATCH`
- `NOTES_REVISION_MISMATCH`
- `APPROVAL_REQUIRED`
- `PUBLICATION_IN_PROGRESS`
- `PUBLISH_FAILED_RETRYABLE`

## 6. Event contract

The platform emits CloudEvents 1.0-style events; events only express state changes and carry no large files:

```json
{
  "specversion": "1.0",
  "type": "zcode.release.candidate.state_changed.v1",
  "id": "evt_01J...",
  "source": "packaging-platform",
  "subject": "cand_01J...",
  "time": "2026-08-18T14:00:00Z",
  "data": {
    "candidateId": "cand_01J...",
    "from": "building",
    "to": "ready",
    "buildId": "build_01J..."
  }
}
```

Minimum event types:

- `zcode.release.candidate.created.v1`
- `zcode.release.build.state_changed.v1`
- `zcode.release.notes.approval_changed.v1`
- `zcode.release.publication.state_changed.v1`

Event consumers must deduplicate by `id`, and treat the query API as the final fact source.

## 7. Auth and security

- Workers use OIDC workload identity or short-term service tokens; OSS long-term keys are not written into GitLab variables.
- API scopes distinguish at least `candidate:create`, `build:complete`, `notes:submit`, `publish:create`, `release:promote`.
- Pre-signed upload URLs must have an expiry, a candidate prefix and a single-object limit.
- The platform server recomputes/reads object digests; the digest submitted by the worker alone must not be trusted.
- Keep a complete audit record before release: initiator, approver, candidateId, notes revision, publicationId, object digests.

## 8. Migration boundary

1. First make the existing GitLab worker generate the v1 manifest and upload the shared directory as candidate objects.
2. Introduce the platform adapter: `create candidate -> build complete -> notes submit -> publish`.
3. The platform takes over approval and final YAML generation; z-code's `release:approve` keeps only a compatibility path.
4. The platform takes over OSS/CDN/release API credentials and gray/stable state.
5. Delete z-code's internal official release scripts, keeping only the local manifest/YAML validation tools.

## 9. Contract acceptance cases

- Retrying with the same `Idempotency-Key` does not create a second candidate/build/publication.
- When any artifact digest in the manifest is wrong, the build does not enter `ready`.
- When the notes revision does not match the candidate, both approval and publish return `NOTES_REVISION_MISMATCH`.
- Calling publish on an unapproved candidate returns `APPROVAL_REQUIRED`, writing no official objects.
- A retry after a publish failure does not rebuild, and artifact digests are unchanged.
- Duplicate event delivery does not cause duplicate state transitions.
- A worker token cannot call `release:promote`.
