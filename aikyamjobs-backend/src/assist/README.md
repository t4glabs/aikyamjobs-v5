# Auto Assist

Lets Application Assist keep running when the team is away (leave, holidays,
the annual break). CV Improver is not part of it and stays manual.

## Modes (Strapi admin → Site Settings → Assist mode)

| Mode | What happens |
|---|---|
| **Manual** (default) | The team reviews everything, as before. Auto Assist does nothing. |
| **Shadow** | Every new application is read and Auto Assist records what it *would* decide. Nothing is decided or emailed. In the review console, its read appears only after a person decides, with "Agrees / Differs". The daily Telegram summary reports the agreement rate. Use this before trusting Auto. |
| **Auto** | After *Auto Assist wait (minutes)*, clear cases are decided and emailed through the same code path as the console's Decide button. Unclear ones are left in the console's **Needs a person** tab and the staff group is told. |

Also in Site Settings:
- **Auto Assist until**: optional. Shadow/Auto switches itself back to Manual at that time and tells the group.
- **Strictness**: `careful`, `balanced` (default) or `broad`. This sets how sure Auto Assist must be before deciding alone. See the table below.
- Turn on **Allow reapply after rejection** with Auto, so not-a-match emails point people to reapply instead of "reply to this email".

Any auto decision can be overridden in the console. The queue's **Decided by** column shows a person's name, 🤖 Auto Assist, or ⭐ Star (auto).

## How one application is decided

1. **CV to text** (`extract.js`): PDF (unpdf), DOCX (mammoth), DOC (word-extractor). Images and scans have no text layer, so they go to a person.
2. **Profile** (`profile.js`): sections, roles with dates, and years worked out in code (Jev is weak at dates and arithmetic).
3. **Redaction** (`redact.js`): name, contact details, address and the personal-details block are removed. Only this redacted form leaves the server, and only it is cached (`cv-upload.parsedCv`).
4. **Jev** (`questions.js`, `jev.js`, pinned to `jev-1.14.0`):
   - a yes/no per checklist item
   - a recruiter's "would you forward this CV?" score and a seniority choice
   - which checklist items are declarations a CV can't prove
   - which roles count towards "N+ years" items
   - guards: is it a CV, and does it contain text aimed at the reviewer
5. **Decision** (`decide.js`, `model.json`): a logistic model fitted on 1,340 of the team's past decisions turns 5 signals into an approve likelihood. Unreadable CVs, non-CVs, CVs with text aimed at the reviewer, and jobs with no apply link always go to a person.
6. **Tips** (`tipWriter.js`): Claude writes 3 strengths and 3 fixes in the team's "Title: explanation" style from the redacted CV and Jev's findings. If Claude is unavailable, pre-written lines (`tip-bank.js`, `tips.js`) are used.
7. **Record + email** (`utils/applicationDecision.js`): the same record, results page and email a person's decision produces. Auto emails speak as the team and say an assist tool helped.

## Calibration (2026-12-07, 5-fold cross-validated against the team's real decisions)

| Strictness | Approve at | Approvals agreeing | Not-a-match at | Not-a-match agreeing | Decided automatically |
|---|---|---|---|---|---|
| careful | ≥ 0.90 | 95.5% | ≤ 0.10 | 89% | ~38% |
| balanced | ≥ 0.85 | 94.1% | ≤ 0.15 | 91% | ~49% |
| broad | ≥ 0.80 | 92.9% | ≤ 0.20 | 85% | ~57% |

The rest go to a person. To refit after changing questions, the Jev version or the team's habits:
1. Run `scripts/assist-backtest.js` on a dataset of past decided applications.
2. Fit a model on the output and update `model.json` and `config.VERSION` together.
3. `scripts/assist-history-report.js` gives aggregate review stats straight from the database (read-only, safe on the server).

## Environment (backend `.env`)

| Variable | |
|---|---|
| `JEV_API_KEY` | Required for Shadow/Auto. |
| `ANTHROPIC_API_KEY` | Tip writer. Without it, the shorter pre-written tips are used. |
| `TELEGRAM_STAFF_CHAT_ID` | The staff group, `-1004349114001`. The existing `TELEGRAM_BOT_TOKEN` bot must be a member. Check with `node scripts/assist-telegram-test.js`. |
| `TELEGRAM_STAFF_TOPIC_ID` | Optional. The group topic to post in, so General stays free: `1208` ("Application"), the first number after the group in a topic link (`t.me/c/4349114001/1208/1209`). If the topic is deleted or closed, posts fall back to General with a warning. |

## Tests

- `node scripts/test-auto-assist.js`: end to end against local Strapi and real Jev, with an invented CV. No email, no Telegram, and it cleans up after itself.
- `node scripts/test-application-review.js`: the console's decide flow.
