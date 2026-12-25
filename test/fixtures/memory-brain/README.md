# The test brain of Memory health (spec learning-memory E, gate E)

Fixed before the panel is measured (constitution P7, plan §11.6.2): `build.ts`, `expected.json` and this hand count
do not change after this commit. If a figure of the product differs, the difference is written down and parked in
the decision queue; nothing here is adjusted to match.

`build(world)` builds the brain `mh` over the API on the movable clock of a test World (installation time zone UTC).
`expected.json` holds what `GET /v1/brains/mh/memory/health?weeks=3` must answer at `2026-11-20T12:00:00.000Z`, the
counts of every item, and the number of lines of the evidence register.

## Definitions (plan §11.2.8, fixed here)

- **Window.** The last `weeks` ISO weeks (Monday to Sunday) in the installation time zone, the current one included.
  `from` is the Monday of the oldest, `to` the Sunday of the current one (dates). A session counts in the week it closed.
- **Declared session.** A session of work `task` closed with a usage declaration: its close brought `used`, even
  empty. A declaration made only when saving an entry does not make a close declared (analyze, clarify decision).
  Sessions of work `compile` or `sleep` never count, declared or not.
- **session_items.** At a declared close, one row per item counted for the session (`counted(S)`, plan §11.2.3 and
  H1): what was shown in retrievals attributed to the session, plus what was shown in contexts the same account asked
  in the 24 hours before the session opened with no session (`trail.session_id IS NULL`) by a credential of work
  `task`. One row per item, whatever the number of times it was shown. Items written by the session's evidence key
  are left out (they can be neither used nor unused for it).
  - `via`: the way of the first time the item was shown among those retrievals (`priority` for corrections, pinned
    and recent summaries of a context; `recent` for the recent entries of a context; `words` for a search by words;
    `direct` for a read by id or address).
  - `origin`: `entry` or `page_reviewed` (every page: a change is accepted when it applies).
  - `used`: declared used in this session (close or save), or rated useful in it.
- **Usage rate.** Σ `used` ÷ Σ rows of `session_items` of the declared sessions closed in the window; `null` when
  there are no rows. Each cut (`byType`, `byVia`, `byOrigin`) is the same sum grouped by that column, ordered by key.
- **Sessions.** `declared`: declared sessions closed in the window. `undeclared`: sessions of work `task` closed in
  the window without a declaration, those that closed themselves included (CA-E8).
- **Week.** For each week of the window, oldest first: `used`, `shown` (rows) and `rate` of the declared sessions
  closed that week; `declared` and `undeclared` as above; `facts`: lines of the evidence register written that week
  (a retraction is a line).
- **Moved.** Entries and pages whose `for` or `against` is not 1.
- **Most used.** Up to 10 entries and pages with `for` above 1, by `for` (highest first), then by id.
- **Misleading.** The `misleading` lines of the window: the item, its note, when, and the links to correct, edit or
  forget it in the web.
- **Expiring soon.** Active entries, not lapsed, whose expiry falls in the next 7 days (`now` < lapsesAt ≤ `now` + 7 d).
- **Awaiting review.** Always 0, kept for older clients.
- **Candidates, Sleep.** `null`, arriving in tranches 3 and 4.
- **Silence.** `lastFactAt`: the time of the newest line of the register; `alert`: whether a silence notice is active.

## What `build.ts` does (all times UTC)

Accounts: Cora (curator; a token for her start hook, an app connection for her agent), Cole (contributor, token),
Fab (service, contributor). Each context is asked with `max=8000`: the 9 short entries, the summaries and the map fit;
E3, E9 and E12 (about 7 000 characters each) never fit — they are served and not shown.

| When | What | Session |
| --- | --- | --- |
| Thu 10-29 10:00–10:11 | Cora writes E1…E12 (decision E1–E3, fact E4–E6, learning E7–E9, note E10–E12; E6 expires by hand on 11-24) and ends the session without summary | S0 (week 0, outside the window) |
| Thu 10-29 10:30 | Cora, in the web, creates P1 and P2 (type `guide`): reviewed | — |
| Thu 10-29 10:40 | Cole proposes P3 (`guide`, cites E5); it applies at once | — |
| Tue 11-03 10:00 | Cole opens SA and asks for the context in it | SA |
| Tue 11-03 10:30 | Cole closes SA: summary SumA, `used` E1, E4, E7 | SA |
| Thu 11-05 09:00 | Cora's token asks for the context, with no session open | — |
| Thu 11-05 10:00 | Cora's app opens SB; 10:05 reads E2 in it | SB |
| Thu 11-05 10:30 | Cora's app closes SB: summary SumB, `used` E2, E10, `misleading` E5 with a note | SB |
| Tue 11-10 10:00 | Cole opens SC; searches «badger» (E3) and «ibex» (P1); 10:30 closes with the summary only (SumC) | SC |
| Wed 11-11 10:00 | Fab: short key of run r1 step 1 (`work: task`), session S1a for it; the key reads E7 (10:01) and E8 (10:02), saves its step record ST1 with `used` E8 (10:07); Fab closes S1a with `used` E8 (10:12) | S1a |
| Wed 11-11 10:30 | Fab: run r1 step 2, session S1b; the key reads E7 (10:31); Fab closes S1b with `used` E7 (10:36) | S1b |
| Thu 11-12 10:00, 10:30 | The same for run r2 with `work: compile`: S2a reads E1, record ST2 with `used` E1, close with `used` E1; S2b reads E2, close with `used` E2 | S2a, S2b |
| Tue 11-17 10:00 | Cole opens SD; searches «kestrel» (E4, 10:05); reads P3 (10:10) and P1 (10:15); rates P1 useful (10:20); closes with `used` E4 (10:40) | SD |
| Wed 11-18 10:00 | Cora's app (a new connection key) opens SE and reads E4 (10:05); never closes it | SE |
| Thu 11-19 12:00 | Cora's token asks for its open sessions: the sweep closes SE (idle 24 h), without summary or declaration | SE |
| Fri 11-20 12:00 | The panel is read | — |

## The hand count

### What each session was shown, line by line

- **SA** (Cole, declared, week 11-02). Its context: no summary exists yet; recent entries E12…E1, of which E3, E9,
  E12 do not fit. Shown, all `recent`, origin `entry`: E1, E2 (decision), E4, E5, E6 (fact), E7, E8 (learning), E10,
  E11 (note) — **9 rows**. Used: E1, E4, E7 — **3**.
- **SB** (Cora, declared, week 11-02). Retrievals attributed to SB: the read of E2 (`direct`). Contexts of Cora in the
  24 h before 10:00 with no session: the token's at 09:00 — SumA (`priority`, the only summary) and the same 9 short
  entries (`recent`). E2 was first shown in that context, so its way is `recent`. Rows: SumA (summary), E1, E2, E4,
  E5, E6, E7, E8, E10, E11 — **10 rows**. Used: E2 and E10 (E10 seen only in the hook's context, CA-C27) — **2**. E5
  is misleading, not used.
- **SC** (Cole, week 11-09): closed with the summary only — **undeclared**, no rows, no evidence.
- **S1a** (Fab, run r1, declared, week 11-09). Reads E7 and E8 (`direct`, learning) — **2 rows**. Used: E8 (declared
  at save and again at close) — **1**.
- **S1b** (Fab, run r1, declared, week 11-09). Read E7 (`direct`) — **1 row**, used E7 — **1**. The step record ST1
  is not shown to it (nothing served it).
- **S2a, S2b** (run r2, `compile`): not counted at all — no rows, not declared, not undeclared, no evidence.
- **SD** (Cole, declared, week 11-16). E4 (`words`, fact, `entry`), P3 (`direct`, guide, `page_reviewed`), P1
  (`direct`, guide, `page_reviewed`) — **3 rows**. Used: E4 (declared) and P1 (rated useful) — **2**.
- **SE** (Cora, week 11-16): closed by itself — **undeclared**.

### Usage rate

- Rows: 9 + 10 + 2 + 1 + 3 = **25**. Used: 3 + 2 + 1 + 1 + 2 = **9**. Rate 9 ÷ 25 = **0.36**.
- By type: decision 2/4 (SA E1 used, E2; SB E1, E2 used) · fact 2/7 (SA E4 used, E5, E6; SB E4, E5, E6; SD E4 used) ·
  guide 1/2 (SD P1 used, P3) · learning 3/7 (SA E7 used, E8; SB E7, E8; S1a E7, E8 used; S1b E7 used) · note 1/4 (SA
  E10, E11; SB E10 used, E11) · summary 0/1 (SB SumA). Sums 9/25.
- By way: recent 5/18 (SA 9 rows, 3 used; SB 9 rows, 2 used) · priority 0/1 (SB SumA) · direct 3/5 (S1a 2, 1 used;
  S1b 1, 1 used; SD P3 and P1, 1 used) · words 1/1 (SD E4). Sums 9/25.
- By origin: entry 8/23 · page_reviewed 1/2 (P1 used, P3). Sums 9/25.

### Sessions

Declared: SA, SB, S1a, S1b, SD = **5**. Undeclared: SC, SE = **2**. S0 closed in week 0; S2a and S2b are compiler work.

### Evidence, line by line (weights; every item starts at 1 for and 1 against)

- **SA close, 11-03 10:30** (Cole, day 11-03): used E1, E4, E7 (+0.50 for each); unused E2, E5, E6, E8, E10, E11
  (+0.25 against each) — 9 lines.
- **SB close, 11-05 10:30** (Cora, day 11-05): used E2, E10 (+0.50 for); misleading E5 (+1 against, error, with the
  note); unused — everything counted that is neither used nor marked: SumA, E1, E4, E6, E7, E8, E11 (+0.25 against
  each) — 10 lines.
- **ST1 saved, 11-11 10:07** (Fab, evidence key `run:r1`, day 11-11): used E8 (+0.50 for) — 1 line.
- **S1a close, 11-11 10:12**: used E8 — the slot (Fab, E8, 11-11) is already `used`, no line; unused E7 (+0.25
  against; slot `unused`) — 1 line.
- **S1b close, 11-11 10:36**: used E7 — the slot (Fab, E7, 11-11) was `unused`: retraction (−0.25 against) and +0.50
  for — 2 lines.
- **S2a, S2b, records and closes**: compiler work — no line.
- **SD, 11-17**: rating P1 useful at 10:20 (+0.50 for, Cole, day 11-17) — 1 line; close at 10:40: used E4 (+0.50
  for; a new day for Cole) and unused P3 (+0.25 against); P1 is marked useful, so not unused — 2 lines.

Lines: 9 + 10 + 1 + 1 + 2 + 3 = **26** (`lines` in expected.json). By week: 11-02 → 19, 11-09 → 4, 11-16 → 3.

Counts (for / against / against of error):

| Item | For | Against | Error | Why |
| --- | --- | --- | --- | --- |
| E1 | 1.50 | 1.25 | 1.00 | SA used; SB unused |
| E2 | 1.50 | 1.25 | 1.00 | SA unused; SB used |
| E4 | 2.00 | 1.25 | 1.00 | SA used; SB unused; SD used |
| E5 | 1.00 | 2.25 | 2.00 | SA unused; SB misleading |
| E6 | 1.00 | 1.50 | 1.00 | SA and SB unused |
| E7 | 2.00 | 1.25 | 1.00 | SA used; SB unused; r1 unused then used (retracted) |
| E8 | 1.50 | 1.50 | 1.00 | SA and SB unused; r1 used |
| E10 | 1.50 | 1.25 | 1.00 | SA unused; SB used |
| E11 | 1.00 | 1.50 | 1.00 | SA and SB unused |
| SumA | 1.00 | 1.25 | 1.00 | SB unused |
| P1 | 1.50 | 1.00 | 1.00 | SD useful |
| P3 | 1.00 | 1.25 | 1.00 | SD unused |
| E3, E9, E12, P2, SumB, SumC, SumR1a, SumR1b, SumR2a, SumR2b, SumD, ST1, ST2 | 1.00 | 1.00 | 1.00 | never shown in a declared task session |

### Week by week

| Week | Used | Shown | Rate | Declared | Undeclared | Facts |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-11-02 | 5 | 19 | 5/19 | 2 (SA, SB) | 0 | 19 |
| 2026-11-09 | 2 | 3 | 2/3 | 2 (S1a, S1b) | 1 (SC) | 4 |
| 2026-11-16 | 2 | 3 | 2/3 | 1 (SD) | 1 (SE) | 3 |

### The lists

- **Moved:** entries E1, E2, E4, E5, E6, E7, E8, E10, E11, SumA = **10**; pages P1, P3 = **2**.
- **Most used** (`for` above 1): E4 2.00, E7 2.00, then E1, E2, E8, E10, P1 at 1.50 — 7 items. Ties are ordered by
  id in the product, so each run of equal `for` is compared as a set.
- **Misleading:** E5 «Lynx has no staging», note «Lynx has had a staging environment since October.», at
  2026-11-05T10:30:00.000Z, with links to correct (`/b/{slug}/journal/correct?entry={id}`), edit and forget
  (`/b/{slug}/journal/entries/{id}`).
- **Expiring soon** (from 11-20 12:00 to 11-27 12:00): E6, by hand on 2026-11-24T00:00:00.000Z. Not E10 (renewed
  by its use on 11-05: lapses on 12-05), not E11 nor E12 (notes of 10-29: 11-28, after the 7 days), not ST1 nor ST2
  (steps of 11-11 and 11-12: lapsed on 11-18 and 11-19), not the summaries (30 days from 11-03 at the earliest).
- **Awaiting review:** always **0**.
- **Silence:** the newest line is SD's close, 2026-11-17T10:40:00.000Z; no notice (`alert: false`).
- **Candidates, Sleep:** `null`, `availableFrom` tranche 3 and tranche 4.

## Since then

The figures above stay as they were counted. Where the product now does another thing on purpose, the test says so:

- **0.14.0 (learning-memory D2).** Only one's own last summary goes into a context by rule; those of others go in by what
  they are worth. So the summary of another account that the count has as shown by `priority` is shown by `recent`: 19 and 0,
  not 18 and 1. Every total is the same.
- **Tranche 3c (learning-memory A5, E7).** `candidates` is no longer null: nothing is one, as no entry reaches 1.5 of
  usefulness (2 × for ÷ (for + against)). `mostUseful` is new; from the counts above: E4 and E7 4 ÷ 3.25 = 1.231, P1
  3 ÷ 2.5 = 1.2, then E1, E2 and E10 3 ÷ 2.75 = 1.091. E8 is 1. `availableFrom` has only `sleep`.
