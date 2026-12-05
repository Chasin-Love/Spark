# Conversation Session Next Decision Review

Goal: expand the conversation-area cases still awaiting product decisions in a fixed order, then write back the catalog, coverage matrix and E2E after product confirmation.

Generation command:

```bash
node scripts/audit-conversation-session-case-coverage.mjs --check --review-next-md
```

## Current status

| Metric | Current value |
| --- | ---: |
| Total product cases | 232 |
| Covered | 126 |
| Awaiting product decision / automation | 36 |
| Total protocol questions | 36 |
| Protocol questions unanswered | 36 |
| Ready case | 0 |
| Blocked case | 36 |
| Next review batch | N01, N02, N03 |
| Current output scope | next review batch: N01, N02, N03 |
| Current output cases | 3 |

## How to use

1. Review the cases in this file's order.
2. Write a clear product conclusion for each `Question`.
3. Go back to the corresponding decision worksheet, change `产品结论` (product conclusion) from `待确认` (pending) to the clear conclusion, and change `Status` to `answered`.
4. Update the source catalog / fault catalog / coverage matrix per the `回写目标` (write-back target).
5. After the product semantics are clear, write the corresponding E2E, then run `pnpm audit:conversation-session-coverage` last.

## Review Queue

### P0-2 model/API request failures

#### N01

- worksheet: `networkSse`
- unanswered questions: 1

| Question | Needs confirmation | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| N01.1 | final state after 401/403, settings guidance, whether user message and queue are kept | auth error, settings entry, queue snapshot | fault N01, fault coverage N01 |

#### N02

- worksheet: `networkSse`
- unanswered questions: 1

| Question | Needs confirmation | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| N02.1 | whether a missing provider/API Key blocks before sending or fails after, and whether the draft is kept | no network request, composer draft, settings entry | fault N02, fault coverage N02 |

#### N03

- worksheet: `networkSse`
- unanswered questions: 1

| Question | Needs confirmation | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| N03.1 | 429 retry policy, queueing during retry, state and queue after final failure | retry count, toolbar retry, queue | fault N03, fault coverage N03 |
