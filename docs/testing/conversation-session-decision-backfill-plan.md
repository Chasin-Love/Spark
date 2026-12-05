# Conversation Session Decision Backfill Plan

Goal: turn the product conclusions already filled into the answers draft into a backfill checklist. This file does not modify catalog/coverage itself; it only lists the facts to write back next.

answers input: `docs/testing/conversation-session-decision-answers.md`

Generation command:

```bash
node scripts/audit-conversation-session-case-coverage.mjs --check --backfill-plan-md
```

## Current status

| Metric | Current value |
| --- | ---: |
| Answered questions | 0 |
| Pending placeholders | 36 |
| Missing question rows | 0 |
| Ready-to-backfill cases | 0 |
| Placeholder-only cases | 36 |
| Partial cases | 0 |
| Missing cases | 0 |

## Ready To Backfill

No ready-to-backfill cases yet. Fill all questions for a case in `conversation-session-decision-answers.md` first.

## Incomplete Cases

| Case | Status | Answered | Pending placeholder | Missing | Next action |
| --- | --- | ---: | ---: | ---: | --- |
| N01 | placeholder-only | 0/1 | 1 | 0 | fill in N01.1 |
| N02 | placeholder-only | 0/1 | 1 | 0 | fill in N02.1 |
| N03 | placeholder-only | 0/1 | 1 | 0 | fill in N03.1 |
| N04 | placeholder-only | 0/1 | 1 | 0 | fill in N04.1 |
| N06 | placeholder-only | 0/1 | 1 | 0 | fill in N06.1 |
| N07 | placeholder-only | 0/1 | 1 | 0 | fill in N07.1 |
| N08 | placeholder-only | 0/1 | 1 | 0 | fill in N08.1 |
| N09 | placeholder-only | 0/1 | 1 | 0 | fill in N09.1 |
| S01 | placeholder-only | 0/1 | 1 | 0 | fill in S01.1 |
| S02 | placeholder-only | 0/1 | 1 | 0 | fill in S02.1 |
| S03 | placeholder-only | 0/1 | 1 | 0 | fill in S03.1 |
| S04 | placeholder-only | 0/1 | 1 | 0 | fill in S04.1 |
| S05 | placeholder-only | 0/1 | 1 | 0 | fill in S05.1 |
| S06 | placeholder-only | 0/1 | 1 | 0 | fill in S06.1 |
| S07 | placeholder-only | 0/1 | 1 | 0 | fill in S07.1 |
| D01 | placeholder-only | 0/1 | 1 | 0 | fill in D01.1 |
| D02 | placeholder-only | 0/1 | 1 | 0 | fill in D02.1 |
| D03 | placeholder-only | 0/1 | 1 | 0 | fill in D03.1 |
| D04 | placeholder-only | 0/1 | 1 | 0 | fill in D04.1 |
| D05 | placeholder-only | 0/1 | 1 | 0 | fill in D05.1 |
| L01 | placeholder-only | 0/1 | 1 | 0 | fill in L01.1 |
| L02 | placeholder-only | 0/1 | 1 | 0 | fill in L02.1 |
| L03 | placeholder-only | 0/1 | 1 | 0 | fill in L03.1 |
| L04 | placeholder-only | 0/1 | 1 | 0 | fill in L04.1 |
| L05 | placeholder-only | 0/1 | 1 | 0 | fill in L05.1 |
| L06 | placeholder-only | 0/1 | 1 | 0 | fill in L06.1 |
| L07 | placeholder-only | 0/1 | 1 | 0 | fill in L07.1 |
| L08 | placeholder-only | 0/1 | 1 | 0 | fill in L08.1 |
| W01 | placeholder-only | 0/1 | 1 | 0 | fill in W01.1 |
| W02 | placeholder-only | 0/1 | 1 | 0 | fill in W02.1 |
| W03 | placeholder-only | 0/1 | 1 | 0 | fill in W03.1 |
| W04 | placeholder-only | 0/1 | 1 | 0 | fill in W04.1 |
| W05 | placeholder-only | 0/1 | 1 | 0 | fill in W05.1 |
| X01 | placeholder-only | 0/1 | 1 | 0 | fill in X01.1 |
| X02 | placeholder-only | 0/1 | 1 | 0 | fill in X02.1 |
| X03 | placeholder-only | 0/1 | 1 | 0 | fill in X03.1 |

## Missing Cases

none
