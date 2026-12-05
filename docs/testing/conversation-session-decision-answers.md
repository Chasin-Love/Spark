# Conversation Session Decision Answers

Goal: collect case conclusions the product has confirmed. The audit script only recognizes lines like `- F09.1 = clear conclusion`; empty answers count as pending placeholders, not confirmed.

How to use:

1. See [conversation-session-next-decision-answer-template.md](./conversation-session-next-decision-answer-template.md) for the next batch of questions needing confirmation first.
2. Fill in a clear product conclusion after the matching `=` in this file.
3. Run `pnpm audit:conversation-session-coverage`.
4. After the audit passes, write the answers back to the matching decision worksheet / catalog / coverage matrix.

## Fill-in Rules

- Keep each question's fixed number; do not change numbers like `F09.1`.
- With no product conclusion yet, leave the part after `=` empty.
- If you decide to prune, still write the conclusion clearly, e.g.: `not covered, reason: ...`.
- A conclusion must convert into stable UI / network / runtime / file assertions.

## P0-1 Compact Failures

Adjudicated and retired (2026-07-05, v4 rework M0 decision cleanup). The per-item conclusions of `F09.1-4 / G11.1-4 / G12.1-4` are archived in [the "adjudication archive" section of the compact decision worksheet](./conversation-session-compact-decision-worksheet.md); the source catalog / fault catalog / coverage matrix / roadmap have all been回写。本节不再保留 `X.Y =` 行，避免审计脚本把已退役协议题统计成 unknown。

## P0-2 Model/API Request Failures

N01:
- N01.1 =

N02:
- N02.1 =

N03:
- N03.1 =

N04:
- N04.1 =

N06:
- N06.1 =

N07:
- N07.1 =

N08:
- N08.1 =

N09:
- N09.1 =

## P0-3 SSE Streaming Failures

S01:
- S01.1 =

S02:
- S02.1 =

S03:
- S03.1 =

S04:
- S04.1 =

S05:
- S05.1 =

S06:
- S06.1 =

S07:
- S07.1 =

## P1-1 Filesystem/Storage Failures

D01:
- D01.1 =

D02:
- D02.1 =

D03:
- D03.1 =

D04:
- D04.1 =

D05:
- D05.1 =

## P1-2 App Lifecycle/Process Failures

L01:
- L01.1 =

L02:
- L02.1 =

L03:
- L03.1 =

L04:
- L04.1 =

L05:
- L05.1 =

L06:
- L06.1 =

L07:
- L07.1 =

L08:
- L08.1 =

## P2-1 Workspace / Tool External Changes

W01:
- W01.1 =

W02:
- W02.1 =

W03:
- W03.1 =

W04:
- W04.1 =

W05:
- W05.1 =

## P2-2 Cross-Session Fault Isolation

X01:
- X01.1 =

X02:
- X02.1 =

X03:
- X03.1 =
