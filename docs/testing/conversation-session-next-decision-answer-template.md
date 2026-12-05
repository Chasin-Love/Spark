# Conversation Session Decision Answer Template

Goal: a fillable template for product confirmation. Keep the `Case` and `Question` numbers in your reply; I will write them back into the worksheet, catalog and coverage matrix by number, then enter E2E.

Generation command:

```bash
node scripts/audit-conversation-session-case-coverage.mjs --check --answer-template-md
```

## Current state

| Metric | Current value |
| --- | ---: |
| Total product cases | 232 |
| Covered | 126 |
| Pending product decision / automation | 36 |
| Current template scope | next review batch: N01, N02, N03 |
| Current template cases | 3 |

## Filling rules

1. Every `Question` needs an explicit product conclusion; do not keep writing `待确认`.
2. If you pick an approach outside the candidate answers, write it in `补充` (Notes).
3. A conclusion must be convertible into stable UI / network / runtime / file assertions.
4. If a question should be pruned, write out the "no coverage needed" reason.

## Answer Template

### N01

- worksheet: `networkSse`

#### N01.1

- To confirm: the final state after 401/403, the settings guidance, and whether the user message and queue are kept
- Candidate answers/verification keywords: auth error, settings entry, queue snapshot
- Write-back targets: fault N01, fault coverage N01
- Product conclusion:
- Notes:

### N02

- worksheet: `networkSse`

#### N02.1

- To confirm: whether a missing provider/API Key blocks before sending or fails after, and whether the draft is kept
- Candidate answers/verification keywords: no network request, composer draft, settings entry
- Write-back targets: fault N02, fault coverage N02
- Product conclusion:
- Notes:

### N03

- worksheet: `networkSse`

#### N03.1

- To confirm: the 429 retry policy, queueing during retry, and the state and queue after the final failure
- Candidate answers/verification keywords: retry count, toolbar retry, queue
- Write-back targets: fault N03, fault coverage N03
- Product conclusion:
- Notes:

## Compact format you can reply with directly

```text
N01:
- N01.1 = 

N02:
- N02.1 = 

N03:
- N03.1 = 

```
