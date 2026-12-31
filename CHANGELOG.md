# Changelog

What each published version of rsc-brain changes. Every release carries the same notes, the launcher
`rsc-brain.sh` as a file of the release and its SHA-256. Versions follow `vX.Y.Z`; updates only move
forward.

## v0.26.1

- ✅ test: the checks can run in a sandbox with no network, and say so (#111)

## v0.26.0

Say «clean what is blocked too», and your agent also does what waits for a person, for that time only.

- **Your agent cleans what is blocked when you tell it to.** It is for who curates the brain. The agent shows you what waits and
  what it would do, and with your yes it approves or returns those proposals and fixes those pages, also the protected ones. Before,
  you had to let its key write to the wiki, and that was for everything and for good. That permission is still there for who wants
  it. **To review** has the sentence to copy.
- **It covers what you were shown, as it was.** What is blocked later waits, and what changed since then is shown to you again. It
  ends when the agent finishes, or after 2 hours.
- **rsc-brain asks you itself when the program of your agent can show it**, as Claude Code does. Then your answer counts, and not
  what the agent says. After a no, for 24 hours only your yes to that question opens a cleanup in that brain, with any of your
  keys. If you change your mind, ask your agent again. In `claude -p` nobody can answer, so nothing is opened.
- **If the program cannot ask, the word of your agent counts**, and the log says that it was so. The server cannot know whether you
  said it. A warning shows when those words are also in an entry or a page that the agent had read. It does not find
  everything. And a program that holds your key can also answer the question by itself.
- **You see it in the log and undo it whole.** One card has who gave the permission, the words and what became of each thing. One
  button puts the pages back, with their protection, and what was returned waits again. What was approved does not wait again.
- **What it never does**: purge, take the protection off a page, give permissions or invite. It writes no correction in your name,
  and a change that would take a person's correction out of the sources of a page still waits for you. If another
  page takes the place of a protected one, that one is protected too.
- **It has limits**: 100 things for each yes, and 100 pages with 100 changes in each cleanup. While a very large one is undone,
  somebody else who writes to that wiki may wait, and get `busy` after 15 seconds.
- **It is on from the start.** Any curator can turn it off for their brain, in Settings → Health.

The email that is yours:

- **Accepting an invitation no longer replaces an email that was confirmed before**, also when an administrator sent it. You join
  the brain and get what it gives, and an administrator confirms your new email in People. Before, whoever got into an account
  and changed its email could make theirs the confirmed one with an invitation. Accepting still confirms the email of an account
  that has none confirmed and where nobody else may have been.
- **When a confirmed email becomes the one of another account**, the account that loses it is always remembered as one where
  somebody else may have been: its next new password by link ends its tokens and connected apps. Before, not when an
  administrator had given the email away. The update does it for those that lost theirs that way in v0.25.0 and did not get the
  account back yet.
- **If you ran v0.25.0, look at who confirmed an email with an invitation.** One that an administrator sent may have replaced the
  confirmed email of an account that somebody else had got into. It cannot be told from an honest change, so the update leaves
  those as they are. In Administration → Audit, look for `auth.email_confirm` with “by its invitation”, and before it
  `auth.email_change` by the same person. Ask each of them, by another way than that email, whether it was them. If it was not,
  do not make them a link for a new password: it would keep the new email. Deactivate that account, which ends its keys, and
  invite the person again with the email they had.
- In People, a curator who does not administer reads who can confirm their own email, and not “another administrator”. The box
  with a link for a new password says how to open it when rsc-brain has no address saved.

Purges:

- **Purging an entry also cleans the comment that a proposal was decided with**, when it quotes what is purged. Before, that
  comment stayed. If you purged an entry before this version and somebody had quoted it in one of those comments, purge the
  proposal too.

Sleep:

- **Undoing a whole Sleep is quicker**: it asks the database less than half as much.

What you will notice when you update:

- Migration 0063 adds the tables of the cleanup. The setting is on in every brain: if you do not want it, turn it off.
- The agents of whoever curates a brain see four more tools, with a read + write key: `brain_cleanup_list`, `brain_cleanup`,
  `brain_review` and `brain_decide`. If you never ask for a cleanup, all works as before.

API and MCP:

- New routes: `GET` and `POST /v1/brains/{slug}/cleanup`, for the key, read + write, of a person who curates the brain. It is closed,
  ended and undone with the routes of a Sleep. The answer of an undo has `waitingAgain`.
- Over MCP `2026-07-28`, `brain_cleanup` may answer `input_required` with a question for the person, to a program that declares
  `elicitation`.
- `sleeps` in the log of the wiki has `kind: "cleanup"`, `permits` and `protectedPages`, for the curators. The settings of the wiki have
  `cleanupEnabled`.
- `brain_review`, `mem_search` and `brain_withdraw` take `session`, as the instructions ask. A search with it is of that session,
  and still looks in all your brains (`inSession` in `GET /v1/search`).
- New codes: `cleanup_off`, `permission_refused` and `not_covered` (403), `whole_only` (400), and `cleanup_open`, `list_over`,
  `list_changed`, `question_over`, `changed_since_shown` and `older_not_shown` (409).

## v0.25.0

You change your own email and name, and whoever administers changes the address of the installation, all from the web. An email
that somebody puts on themselves gives them nothing until it is confirmed.

- **Change the email you sign in with**, in Profile → Account, with your password (and the code, with a second factor), up to
  5 times a day; going back to the last one that was confirmed does not count, and is never refused for that. Your password, your tokens and your connected apps stay. Your other sessions end, and so do the
  links for a new password that were not used yet, except one that an administrator, or the terminal, made while your email was
  not the last one that was confirmed. The old email is told, when mail is set up. RSC Factory knows people by their email: change it there too.
- **An email you put on yourself starts as not confirmed.** You sign in with it as usual and keep all you had. What somebody
  gives to that email (a brain, a role, administering) waits as an invitation, as if nobody had that email. It becomes yours
  when an administrator confirms it in People, or when you accept an invitation that an administrator sent. One that a curator
  or a service sent gives what it says, and does not replace an email that was confirmed before. An administrator's own
  counts as confirmed while they are one, and another administrator can confirm it in People.
- **If somebody put your email on their account**, an administrator takes it off them in People, and the link of your
  invitation works. They cannot put it on again until an administrator lets them, or until you came in and left it.
- **If a stranger got into your account and changed its email**, ask an administrator for a link for a new password, or make
  it at the terminal of the server. The link puts back your last confirmed email, ends the
  sessions, the tokens, the connected apps and the links the account made for others, and turns the second factor off. Its page
  says so before you use it, with the email you will sign in with. If the account administers, make the link at the terminal,
  and once in look at the address, the outgoing mail server, the services and their keys, and who administers and the open
  invitations, in People: a new password does not undo what somebody changed there. If you changed the email yourself and forgot the
  password, the same happens, and you are told. The link you ask for with “Forgot your password?” changes no email.
- **A link for a new password says which address it opens**, at the terminal and in People, for you to check that it is yours: an
  administrator can change it, and so can a stranger who got into the account of one. The terminal also gives the end of the
  link, to open at the address you know.
- **Change your own name**, in Profile → Account or in your card in People. What you signed shows the new one. Nobody changes the
  name of somebody else. A name or an email with characters that nobody sees is refused.
- **Change the address of the installation**, in Administration → Branding. It goes in the links, the invitations, the emails and
  what agents are told, and the other administrators get a notice. `install --domain` changes it too when it was the one of the
  domain before; one that you set by hand stays. If an install was cut before it was done, the next install or update finishes
  it, also an update with no newer version to go to.
- **Profile has four tabs**: Account, Security, Agents and Notices.
- **There are no keyboard shortcuts any more**, nor the list that `?` opened. Each did what a button on the screen does. Search
  opens from its button in the side bar. Tab, Enter, Escape and the arrows work as before.

Sleep:

- **You stop a Sleep that is under way from Memory use too**, also when it has changed nothing yet. Before, the button was only
  in the log of the wiki, once there was something to undo.
- **If something changed after it**, such as a page you corrected by hand, you can stop it and leave it as it is. If you had
  written a comment, it says that the comment is not kept; and if somebody undid the Sleep meanwhile, it says that.
- **An agent whose Sleep you stopped is told so**: who stopped it, whether it was undone, and not to begin another unless you
  ask for one after that. It used to be told that its changes were kept, and to start again.
- The name of a person or of a key, in a message that agents read, has no hidden characters.

What you will notice when you update:

- The email of everybody who has an account counts as confirmed. Migration 0062 does it, in less than a second for thousands of
  accounts. Nobody signs in again.
- **Members** and **People** mark the emails that are not confirmed. In Members, an email like that finds nobody, as one that
  has no account.
- **Before you confirm an email** you are told what its open invitation gives. That invitation stays in People, to send again or
  withdraw. Deactivating a person withdraws the open invitations for their confirmed email. The one for an email they put on
  themselves stays open, as it may be for somebody else, unless only they gave what is in it. The question before says so.
- **A new password made with a link** also ends the tokens and the connected apps of an account when its email is not the last
  one that somebody else confirmed, or was not at some moment since the last such password, also an administrator's: whoever
  changed it may be a stranger. If the email is the one it always was, they go on working as before.
- `rsc-brain admin reset-link`, with an email that nobody has, says who administers and gives the command for each of them. It is
  how you get back in if somebody changed your email.
- The invitation page of an email that has an account here offers to accept with that account, and makes no second one.

API and MCP:

- New routes: `POST /v1/me/email`, `PUT /v1/me/name`, `POST /v1/invitations/join`, and `email/confirm`, `email/free` and
  `email/allow` under `POST /v1/admin/accounts/{id}/`.
- For a service such as rsc-factory, an email that is not confirmed is an email that nobody has: `POST /v1/access` answers
  `found: false`, and the people it gives a brain to are `invited`, `raised` or `already`, also after they accepted
  one of its invitations, until an administrator confirms that email. It needs no change.
- `GET /v1/me`, `GET /v1/people` and the members of a brain say `emailConfirmed`. People also has `emailToConfirm`,
  `emailsTakenOff` and `invitationOpen`, and the page of an invitation reads `hasAccount` and `accountOff`.
- `GET /v1/brains/{slug}/sleep` has the one under way in `current`, for the curators.
- `POST /v1/auth/reset/look`, `POST /v1/auth/reset/confirm` and `POST /v1/admin/accounts/{id}/reset-link` answer `recovery`:
  what the link does besides, or null. `GET /v1/admin/accounts/{id}/to-check` answers `staysOpen`.
- After a person stops the Sleep of a key, `brain_sleep` and `POST …/sleep` with that key answer `409 sleep_stopped` until the 2
  hours of that one are over, unless they send `"again": true`, for when the person asks for one after that. The prompt `sleep_brain` does. `409 sleep_ended` says
  who stopped it.
- New codes: `email_changed`, `email_confirmed`, `email_taken_off`, `invitation_for_another`, `invitation_own`, `sleep_stopped`
  (409) and `too_many_changes` (429).

## v0.24.0

Say «do Sleep», and an agent goes over the whole memory of a brain and leaves it tidy.

- **Sleep: one pass over everything the brain remembers.** Your agent takes what is useful to pages, joins the entries that say
  the same, corrects what misled somebody and cares for the wiki. It ends with a summary and a list of what only you can
  decide. The server has no intelligence of its own: it gathers what there is to go through, in one answer, and the agent does
  the work.
- **Nothing starts by itself.** Memory use says whether a Sleep is due and why: 24 hours have passed since the last one, and
  there is something new to go through. You may ask for one at any time.
- **It has limits.** 20 pages, 40 changes and 200 joined entries, in 2 hours, and one at a time in each brain. It writes no
  corrections, forgets nothing and purges nothing. What touches a protected page or goes against a person's correction waits for
  you, as with any agent.
- **You undo it whole**, with one button, in Memory use or in the log of the wiki. The pages go back to how they were and the
  entries it joined are apart again. If somebody changed one of those pages later, you are asked first. While an agent is still doing it, the
  same button stops it. What it wrote in the
  journal stays, and what it took from there does not go back to what is compiled by itself, as with any change you undo.
- **What it leaves for you** shows in Memory use and in Health. It does not count in To review, which only has what waits for
  a decision.
- **Your settings**, in Settings → Health: turn it off, how many hours there are between one and the next, and how many entries
  make one due.
- **A service can be in charge**, such as rsc-factory. While it is, other agents are not offered the little care of the wiki
  when they save. If it is 72 hours late, they are again, and Memory use says so. A curator can take it out.

What changes if you never ask for a Sleep:

- **The little daily care** that an agent does after it saves something may now take to a page what agents keep using, besides
  what is safe to fix. It is still once a day, three things at most, after your answer. Turn Sleep off to have it as before.
- **The address of a merged page is not lost.** If you undo a merge, and then undo that undo, the old address and the links to it
  lead again to the page it was merged into. They used to be lost.
- **An address that a page has now is not taken from it**, when you undo parts of a change, or part of it was undone before. If a
  page of the same change that stays as it is has the address since, the undo is refused, and says which page has it. It used to
  take the address from that page without a word. Undo that page too, or move it first.
- **A purge also cleans the addresses that only the history keeps**: the one of a page, or of a move, that was undone, or one
  that a text mentioned once. Nobody could move those, so the words stayed there. Another address, made at random, takes the
  place of each. An address in use still stops the purge, and says which and what can be done: it used to send you to purge or
  withdraw a proposal, or to move the page, and that was not enough. A very short word may be part of many of those old
  addresses, of other pages too: all of them change.
- **A mention that went with the text a purge takes is off every page that had it**, and not only off the one you name.
- **A purge of a proposal also empties the comment** that the health of the wiki keeps of its undo.

When you update: Sleep is on in every brain, and none is due until 24 hours after the update. Which entries of a journal may say
the same is worked out a little every ten minutes, the newest first: a journal of 80 000 takes an hour or two. Nobody waits for
it, and a Sleep compares the newest when it opens.

API and MCP:

- New tools: `brain_sleep` and `brain_sleep_done`, 35 in all. `brain_sleep` with `"status": true` says how it is and opens
  none. `brain_undo` takes the id of a Sleep (`slp_…`) and `partial`. There is a prompt too, `sleep_brain`.
- New routes: `GET` and `POST /v1/brains/{slug}/sleep`, `PUT` and `DELETE /v1/brains/{slug}/sleep/keeper`, and `done`, `undo` and
  `end` under `POST /v1/sleeps/{id}/`.
- `brain_propose`, `brain_write`, `brain_undo`, `brain_decide`, `mem_relate`, `mem_forget` and `mem_update` send the `session` they
  are given. It only matters while your key does a Sleep: what names no other session of yours is of the Sleep.
- `brain_health` with `"small": true` may have `candidates`. The log of a wiki says of which Sleep each line is (`sleep`,
  `sleeps`) and whether it is the line of the change itself (`own`), and `GET …/memory/health` gives the last one in `sleep`, which was `null`; `availableFrom` is empty now.
- Undoing a change goes in the turn of its caller, as a search does: four at once, and the rest wait.
- `PUT …/wiki/settings` takes `sleepEnabled`, `sleepHours` and `sleepEntries`. An export brings them.

## v0.23.0

What agents keep using earns a page in the wiki, and what you undo counts.

- **Candidates to a page.** An entry of the journal that three sessions or more have used, and that has proved useful (1.5 or
  more), is a candidate. It does not lapse, and it is the first thing an agent is given to compile, even if it was
  collected before and reached no page. Nobody has to approve it: the agent writes the page, it applies at once and you can
  undo it. When a page cites the entry, it is a candidate no more. Summaries and corrections never are.
- **Memory use shows both lists**: the candidates, with how useful each is and how many sessions used it, and what has been most
  useful to your agents, entries and pages.
- **The candidates never keep the rest out.** While other entries wait to be compiled, they take half of the room at most.
- **What you undo teaches the memory.** When a curator undoes a change of the wiki, the entries that change had added as
  sources count one error each, and go lower in searches. If you bring the change back, the error is taken back. What an
  agent undoes says nothing against them. A merge or a split you undo says nothing of what its pages cited before.
- **What was undone does not come back on its own.** Its sources are not given to compile again, not even with a new text,
  unless they earn it anew: three sessions, opened after the undo, that used them. If the change is brought back, by undoing
  that undo or by a curator's hand, they are as before; a key does not bring back what a person undid. An entry that a page
  in force cites is given when it has a new text, whatever was undone before.
- **What waits to be compiled is what an agent gets.** The number in the overview, the list and the sessions with something
  to compile count the candidates, and leave out the sources of what was undone.
- **When you update:** nothing starts as an error. What was undone before the update counts nothing against its sources.
  Entries that agents already use a lot may be candidates from the first day. The sources of what was already undone are
  written down (migration 0060: a few seconds for 80 000 undone parts), and earn their place with what uses them from now on.
- API and MCP:
  - `brain_compile_pack` and `GET /v1/brains/{slug}/wiki/compile` give the candidates first in `entries`, their ids in
    `candidates`, and how many did not fit in `remainingCandidates`.
  - `GET /v1/brains/{slug}/memory/health` fills `candidates`, which was `null`: `count`, and up to 20 `items` with their
    usefulness and the sessions that used them. `mostUseful` is new. `availableFrom` only has `sleep` now.
  - The evidence of an entry may have two new facts, `person_error` and `person_error_retracted`. Their `session` is
    `change:` and the id of the change that was undone.

## v0.22.0

The wiki has its place in the side bar, and its pages are a library.

- **Pages, Graph, Decisions and Log each have their own entry in the side bar**, under Wiki, one click away from any screen of
  a brain. The row of tabs is gone. `g g` goes to the graph. On a low screen the entries scroll and the foot of the bar stays.
- **The pages open with a front page**: how many there are and what changed today, what changed last beside it, and the areas.
  A wiki of up to 200 pages shows the pages themselves, each under its area; a larger one, its largest areas, or the ones
  that changed last when they are all about as big, and every area is a click away and found by its name.
- **Find as you type**, with `/` from anywhere on the screen: every word, in any order, with or without its accents, in the
  title, the address and the summary, the best match first. Filters say how many pages each would leave.
- **Look at a page without leaving the list.** The arrows go from one to the next with its text beside them, `Enter` opens it,
  and on return the list is where it was. The address keeps all of it.
- **It follows what agents write while it is open**, with your place in the list kept. In a wiki of thousands of pages what is
  counted over all of it comes at most twice a minute.
- **When you are no longer in a brain, nothing of it stays on screen**: whichever screen of it is open says so as soon as it
  knows. A server that fails, or no network, still leaves what you were looking at.
  The same when somebody else signs in from another tab: the page becomes theirs, with nothing of yours.
- The graph, the health and the index of a wiki take turns too when one person or key asks for many at once.
- API: `areas=top` and `areas=all` in the map of a wiki; `words`, `facets` and `sort=best` in its pages, whose rows bring the
  summary; and the log says the titles of the first pages each change touched.

## v0.21.0

Everything that waits for your decision is in one list, and more contrast is there on dark too.

- **«To review in all» has what waits in every brain you curate**, what has waited longest first, with its brain, why it waits,
  who sent it and when. Filter it by brain, or by reason: a protected page, a person's correction, what a person
  marked as fine, or sent when the brain asked first. When something waits in more than one brain, the counter at the foot of the side bar and the greeting of Home
  lead there; with one, to its own list, as before. `g q` goes there.
- **After deciding one you go on to the next**, with its button or with `n`, without going back to the list. You can leave one
  for later. If somebody else decided it first, it says who, and goes on. When nothing is left, it says when the last one was
  decided.
- The list and its counter change by themselves while it is open.
- **More contrast is a switch apart from the mode**, in the menu of your account: on light, on dark, or on your system's. The
  graph, the sign-in, the portraits of the brains and the charts have it too, and so has the page that connects an agent.
  What cannot be used at that moment has a broken edge there, in place of paler words.
- **When you update:** whoever had chosen high contrast stays as they were, on light with more contrast. Whoever follows a
  system that asks for dark and for more contrast sees it on dark now; before, it was always on white.
- API: `GET /v1/proposals` lists what waits in the brains you curate, and `GET /v1/proposals/events` says when it changes. They
  answer a curator, in the web or with a read + write key; administering the installation gives nothing there.

## v0.20.1

- 🐛 fix: limit Stop reminders to sessions opened in this conversation (#103)

## v0.20.0

Your wiki stays healthy, and an agent can do the work. Ask one to «care for the wiki».

- **Health is a new page.** At the top, how many things need a look, who can fix them (an agent alone, an agent that reads the
  pages first, or you), and when the wiki was last cleaned, by whom. Below, one kind of problem at a time, the most
  important first, ten at a time. Two titles almost the same are shown one over the other, with what differs marked.
- **An agent knows what to do about each problem.** The health it reads says how to fix each kind, with which tool, and what
  is safe without asking. Every fix is one change in the log of the wiki, with undo.
- **A little care every day, without making you wait.** When nobody cleaned a wiki for a day, the next agent that saves something
  in its journal finishes your task and then fixes three things at most, all of them safe, in a change of their own that you can
  undo alone. An agent that only looks something up for you is not asked, not even when it corrects an outdated page on the way
  or closes its session. It merges or splits pages and settles contradictions only when you ask for the cleaning.
- **«Fine as it is».** A law that is long because it is long is no problem. Mark it, with why, and it stops counting and
  agents are not asked about it again. You can mark a whole kind at once. A mark goes by itself when a long page grows a
  quarter more, or when one of two alike titles changes, and counts again if the page goes back. What was marked, and
  the last marks that went, show in Health.
- **What a person decided stays.** An agent does not mark anything on a page a person protected or corrected, and does not
  take off what a person marked. A change of an agent that would take off your mark (it merges two
  pages you said are different, or goes back to a longer page) waits in «To review», and the rest of it goes in.
- **What you undo is not proposed again.** If you undo a repair of an agent, what it repaired waits for you in Health, with what
  you said, until you change those pages or mark it as fine.
- **A page is no longer behind because of an ordinary word.** The page `legal` is not called stale because somebody wrote «legal»:
  only `[[legal]]`, `page:legal`, a link or code quotes name it. Nor because an agent named it in the summary of its session.
- **A forgotten proposal no longer stops the care of a wiki.** What it is about is left out, and the rest is still offered.
- **What an agent could not settle, it leaves to you**, with a note at the top of Health.
- The health of a wiki of 78 000 pages is ready in about a second.
- **A request that is refused before it is read whole gets its answer.** With a big file (a logo, an import) the
  connection could be cut first, and the reason was lost. The server reads up to 8 MB more to let it arrive, for up to 50
  connections at once.
- **When you update:** the contradictions you had marked as known debates stay as they are. The first agent that saves
  something in the journal of each brain with problems may be asked for a little care.
- API and MCP:
  - `brain_health` and `GET /v1/brains/{slug}/wiki/health` answer more, and take nothing away: `counts` and `left` for each
    kind, `todo` (what to do, in order), `waiting`, `marked`, `ended`, `longChars` and, in `maintenance`, `last` and `looked`.
    `limit`, `kind` and `offset` go through a list in parts.
  - `brain_health` with `"small": true` (`?small=1`) gives the few problems of that daily care. It is offered in `care`, in the
    answers of `mem_save` and `mem_update`. If the offer fails, what was saved is answered as saved, and the log says
    `afterwards_failed`. `mem_context` and `GET …/context` do not send `cleanup` any more.
  - Two new tools, 33 in all: `brain_health_ok` marks what is fine, for a key that may write to the wiki, and
    `brain_health_done` says that what is left is for a person. In the API, `POST …/wiki/health/ok` and `…/health/done`.
  - The health says when it was looked at, `checkedAt`. It goes back with a mark of a stale page and with
    `brain_health_done`: what changed after it is not marked unread (`409 health_changed`), and what came after is
    offered, not left for a person (`newer`).
  - `"maintenance": true` in `brain_propose` and `brain_write` is only for what the health asked for, and the tools say so. A
    correction an agent makes on its own goes without it, so it does not count as the cleanup of the day.
  - `brain_not_found` tells an agent to use the address that `brain_list` gives. Over HTTP it says what it said.
  - `undoable`, in the log, is false for a key when the undo would take off what a person marked, and the undo answers
    `403 undo_needs_person`.
  - A page says its `url`, which a page made out of it may cite.
  - `held` may give a new reason, `marked`: the part would take off what a person marked as fine.

## v0.19.0

Every database orders its results the same way, with or without the `pg_search` extension.

- **`pg_search` is no longer used.** Where it was installed, results were ranked by BM25, and DOCS said that was better. It no
  longer was. Of 40 fixed searches of each kind, BM25 put the answer among the first five in 14 about long texts, 35 with
  rare words, 37 with numbers and 32 questions; the ranking of rsc-brain itself finds at least 27, 37, 39 and 34. It also
  took 10 seconds or more with some very long texts.
- **Catalan is marked in what a result shows, on every server.** Where the database parts words at the «·», as in the
  installation rsc-brain makes, «col·laboració» was found and not marked. And of a phrase in quotes only some words were:
  «contractació pública» marked «pública» alone.
- **When you update**, the two indexes rsc-brain made for it (`pages_bm25` and `entries_bm25`) are removed, so saving a page
  costs less. The extension stays, because it is yours: if nothing else uses it, drop it with `DROP EXTENSION pg_search;`.
  Without `pg_search`, results do not change.
- `pgvector` is used as before, for search by meaning. In the log, `"event":"search"` now says `pgvector` or `no_pgvector`,
  and `search_index_failed` is gone.

## v0.18.0

- **People is a manager**: everyone you may manage in one list, in which brains and with which role, and the panel of each
  person to change it. A curator sees only the people of the brains they curate. Inviting happens there too, and open
  invitations wait in the same list.
- **Every change to who curates a brain is told** to its curators, on their home for 30 days, and by mail when it is set up. A
  curator who was deactivated has those 30 days from the day they come back.
- **An invitation gives only what whoever gave it could still give** when it is accepted, and its link lasts only while whoever
  was handed it may have it. If they are demoted or deactivated, the link stops working, the invitation stays, and People says
  it has to be sent again.
- **After this update, open invitations to be an administrator, or to create brains, lose that right**: nothing recorded who had
  given it. They still open the brains they name, when whoever sent them can still give those. Give the right again: invite the
  same email again from People, or change it once the person is in.
- **Open invitations that had been sent again have to be sent once more** after this update: nothing recorded who had their link.
- **A change of the outgoing mail is told to the other administrators**, on their home and by the mail server there was. Before
  an administrator goes, People says whether they were the last to change it, and which services work with a key they made.
  Whoever was an administrator in the last 30 days, or becomes one later, is told too.
- **Every change to who administers is told** to that person and to the other administrators, with who did it.
- **Security:** what an administrator had asked for and was still waiting no longer goes ahead once they are demoted or
  deactivated. Administrators' changes that wait too long for others answer that the server is busy, and change nothing: try
  again.
- **Screens keep up with an agent that writes faster than the server answers**, and an old answer no longer replaces a newer one.
- **In the live panel of Activity**, whoever only reads or contributes no longer sees the name somebody else gave their key: it
  says "unknown program". Curators see it. The log of the wiki goes on naming the key that made each change.
- A new password no longer lets in someone who was signing in with the old one at that moment, and its page says that agents
  and connected apps go on working, and where to revoke them.
- API: `GET /v1/people` lists who you may manage, and `GET /v1/invitations` answers `linkEnded`, whether an invitation has to be
  sent again, and `canCreateBrains`, whether it gives that right.

## v0.17.0

A new installation asks whether search may find things by what they mean, and large wikis answer sooner.

- **The setup asks about search by meaning.** It is a fourth step, after the installation key: you choose who reads the
  texts, a paid service or a program of yours, and accept its warning by name. «Not now» leaves it off. Nothing leaves the
  installation until you accept.
- **Home asks an administrator once** when nobody has decided yet: installations made before this version, or without a
  browser. «Not now» settles it for everyone. It never goes on by itself.
- **The list of pages is much quicker in a large wiki.** It counted every link of the wiki to show those of a few pages.
  With 77 000 pages, a list that took 12 seconds takes about one, with the same pages and the same numbers.
- **A search with common words is quicker in a large brain.** How many texts have a very common word is kept for ten
  minutes, in proportion to how many texts there are, and counted again when the brain grows or shrinks by more than one in
  fifty. It only weighs the words: what is found is always read at that moment. With 77 000 pages, half the searches take
  40 ms or less, where it was 62 ms on the same machine.
- The warning of search by meaning is in Spanish too when the web is.
- API: the settings of search by meaning (`GET /v1/admin/meaning`) say `decided`: whether somebody turned it on, or left it
  off, once.

## v0.16.0

What an agent writes with a valid key is accepted. Nobody has to look at it, and nothing asks you to.

- **«To review» holds only what waits for you**: changes to a protected page, and changes against a person's correction.
  Before, it also counted every change already in the wiki, so with agents at work it only grew.
- **A key that writes to the wiki directly waits too when it goes against a person's correction.** Before, `brain_write`
  wrote over it without a word. Now that part waits for a person, the answer says why, and the rest is written. Such a key
  still writes to protected pages, and decides what waits.
- **A page a person corrected does not come back by itself.** If it was taken away, a new page at its address, or one moved
  there, waits for a person.
- **A key no longer undoes a page a person corrected**, nor a merge that moved the links of such a page, nor writes over later
  changes to a protected page. A curator does it in the web.
- **A purged proposal leaves nothing waiting.** One applied in part kept its emptied parts in «To review», where they could be
  approved. Now they are discarded, and what had applied keeps its history. The update does the same with those purged
  before, and so does importing an older export.
- **Pages no longer say «Unreviewed» or «Reviewed by an agent»**, and the wiki, the graph and the search lose those filters
  and marks. Search no longer puts a page lower because nobody had looked at it.
- **Undo is in the log of the wiki.** Each line a curator can undo has «Undo». It opens the change, with every part before
  and after, and undoes it whole or by parts, as always: exact, with a warning when a page was written since, and with a
  comment that teaches the agent. The old addresses of «Review later» lead there.
- **«When agents change the wiki» is gone from Settings.** Every brain applies agents' changes at once. To make a page wait
  for you, protect it.
- **When you update:**
  - The notices you have now go away. Every change that was waiting to be looked at counts as accepted. No text of the wiki
    changes, and every change can still be undone.
  - A brain set to «Ask first» starts to apply changes at once. Its audit says so, and its curators get one notice
    (`GET /v1/me/notices`). If you want some of its pages to wait, protect them. The proposals that were already
    waiting go on waiting for you: the update applies none of them.
  - Who kept or undid each past change, when and why stays in the history.
  - It takes well under a second, also in a wiki of 80 000 pages: no page is written again, and search goes on as before.
  - A copy or an export of an older version is still accepted, and brings no notices.
- API and MCP:
  - `brain_keep`, `POST /v1/wiki/changes/{id}/keep` and `POST /v1/brains/{slug}/wiki/changes/keep` are gone. There are 31
    tools now.
  - `GET /v1/brains/{slug}/wiki/changes` and `brain_changes` give every change, newest first. The state of a new one is
    `accepted`; `state=pending_review` is a `400`. The detail of a change has no `fingerprint`, which was only for keeping.
  - `POST /v1/brains/{slug}/wiki/write` and `brain_write` answer three more fields: `held` (what waits, with why),
    `proposalId` (the proposal that keeps it) and `message`. They are empty or null when everything was written. When all of
    it waits, `applied` is `false` and `logId` and `undo` are null: check `applied`.
  - `POST /v1/wiki/changes/{id}/undo` and `brain_undo` answer `403 undo_needs_person` to a key when a person's correction
    points at a page of the change or at one whose links it would move back, or when it sends `overwrite` for a protected
    page. `undoable` in the log says the same.
  - The filter `unreviewed` of `GET /v1/brains/{slug}/wiki/pages` is a `400`.
  - `reviewChange` and `agentReview` are gone from a page (`GET /v1/brains/{slug}/pages/{address}` and `brain_page`).
  - In the answers, `unreviewed`, `reviewedByAgent` (false), `stats.pendingReview`, `awaitingReview` (0) and `writeMode`
    (`auto`) stay for older clients. `writeMode: "ask_first"` is a `400` that says what to do instead.
  - Each line of `GET /v1/brains/{slug}/wiki/log` says the `change` it tells of and whether you can undo it (`undoable`).

## v0.15.1

- **The first page shows each brain alive.** Every brain has a portrait drawn from its own areas and links, with its size,
  how much it was used in the last seven days and what waits for you. Below, the latest changes in all of them.
- **The graph is in three dimensions and turns by itself.** You choose how many groups are drawn, with a slider or a number;
  the biggest go first, and it says how many are left out. It can be stopped, moved, zoomed, or seen flat.
- **Activity is a live panel.** The last 24 hours as bars by kind of use, where you can pick a stretch; who touches what, as
  streams from each person or agent to each area; and the sessions in progress. Every chart has its table.
- All of it stands still for those who ask their system for less motion, and works with the keyboard.
- **Security:** a link for a new password that an administrator makes for someone else ends when that administrator is
  demoted or deactivated. Before, it went on working for its hour.
- **Security:** a sign-in that was checking the old password while a new one was being saved no longer opens a session.
- No migration.

## v0.15.0

What is said deep in a long text is found.

- **With search by meaning on, long texts are read by pieces.** Until now a text had one meaning for all of it, and only of its
  first 8 000 characters: what came later was not found by its meaning. Now it is cut where its headings or its paragraphs end,
  and each piece has its own. The text still takes one place among the results.
- **What a result shows is the part that matches**, also far into a long page, by words too. Before, past the first 8 000
  characters it showed how the page begins. Of a quoted phrase, the part that says it as it was asked.
- After the update the long texts there are get prepared again in the background, and their text is sent again to the provider you
  accepted, now whole. Meanwhile they are found as before. Nothing is sent if search by meaning is off.
- What the provider refuses of a long text no longer keeps the rest of it out, and a text somebody keeps changing no longer
  keeps the others waiting to be prepared.
- A start context of the largest size is always whole. With many page titles full of quotes, what an agent's tool gave could be
  cut; and asking for more room could give less.
- After a password or a key taken out of a text, the next word is no longer lost from a search by meaning.

## v0.14.6

- **A new way in.** The form is at the right, and at the left a living brain in three dimensions: areas light up, and their
  sparks run along its fibres to light others. The same frame serves signing in, the first account, invitations, a new
  password and the pages where a person connects an agent.
- The form works before the brain arrives and never moves because of it. What is written in the password has no effect on it.
- It can be stopped, and the browser remembers it. It stays still for those who ask their system for less motion, and where
  there is no graphics card. On a phone it is a band above the form.
- The brain is only downloaded on these pages, from the installation itself.

## v0.14.5

- The overview: the words of a figure no longer run out of its card, and what waits for you has its own row above the figures.

## v0.14.4

- **The members of a brain have their own section** in the side bar. They are no longer inside Settings, which now opens on
  the agents.
- **How long entries last without use reads as a list**: each type of entry on its line, with its days or "never", and what
  changed is marked before it is saved.
- If two curators change those days at once, the second one sees what the first one saved and decides.
- When a brain is left without an active curator, the people who can fix it are told how.

## v0.14.3

- **The overview of a brain is now a board of charts.** How much it is used, who uses it, what its wiki holds, what is read
  most and how it grows, over 24 hours, 7, 30 or 90 days. Each chart says its figures under the pointer or the keyboard, and
  has the same data as a table.
- The areas of the wiki are a map: the bigger the box, the more pages, and its colour says how many are current. A box opens
  its area.
- What came in during the period stands beside each total.
- A curator sees everybody's use; anyone else sees only their own, and the screen says so.
- The health of the wiki lists only what there is to look at, and each line goes to it.
- API: `GET /v1/brains/{slug}/charts?days=1|7|30|90&tz=` answers what the board draws. Nothing else changes.

## v0.14.2

- **A very large wiki opens again.** «Pages» gave an error in a wiki with thousands of areas, and so did the pages thousands
  of others link to: their answer was longer than one answer may be. The web now asks for them in parts.
- A page shows the first 8 links of each kind, and a button for the rest.
- **The log reads better**: by days, one line a change, and under it when, by whom and how many pages. It names the pages
  only when they are one or two.
- The empty screens of the wiki say what is true: what a decision is, and that pages come from agents and people, not only
  from what a curator approves.
- **An agent that reads a page thousands link to gets the whole page.** Its answer was cut in the middle; now the links that
  come to it are cut to the first 100, those that replace or contradict it always there, and `links.inLeft` says how many are
  not. The same when that page is edited or protected: it was saved, but the web said it had failed.
- If something changes while a large wiki loads, the web starts again by itself.
- API: `GET /v1/brains/{slug}/pages/{address}?include=history` may answer in parts (`pageChunk`), as the map does. Without
  `include=history` nothing changes.

## v0.14.1

- **The graph of a very large wiki is drawn again.** With more than 2 000 groups (a wiki of laws, with one group a law) it said
  "too big" and drew nothing, and no filter helped. Now it draws the largest groups, says of how many, and the filters look in
  all of them. Where the pages have nothing deeper to split them by, it draws the 500 with most links.
- With many groups their boxes are smaller, so they do not cover each other, and every name that fits is written.
- Under a filter, a group keeps its title.
- API: `GET /v1/brains/{slug}/wiki/graph` answers `left`, how many groups or pages were left out (0 when it is whole).

## v0.14.0

Searches and the start context go by what each thing is worth.

- **What helps goes up, and what misled goes down.** A result is worth its relevance × its age × how much it can be trusted × how
  useful it has proved to be × whether a curator pinned it. Agents have been saying since 0.11.0 what they use and what misled
  them; now it counts. Not being used never lowers anything; only being wrong does, and never to less than half.
- **Each result says why it is where it is**: `score`, and `factors` with the five. `order=date` gives the newest first
  instead.
- **The start context is made of what is worth most.** With a task, entries and pages together, and only what is about it.
  Without one, the entries. The map has an eighth of the room kept; what is pinned and not about the task takes a quarter at
  most; of the summaries, only your own last one goes in by rule (or, when a service names an agent, the last of that agent).
  The parts are now `corrections`, `last summary`, `pinned`, `about your task` or `entries`, and `map`.
- **A long task is no longer refused**: its first 2 000 characters are used, and the answer says so. And the context now looks
  by meaning too, when that search is on.
- **With search by meaning on, the second page of results no longer repeats some of the first and skips others.** The order
  came from the place of each result among those read, and that changed with how many were asked for.
- With search by meaning on, `why` is `words+meaning` for what is found both ways.
- **Secrets in a search or a task are not sent to the provider of meaning**: they are taken out first, as they were from what is
  kept. And the warning accepted to turn it on now says that what is searched for is sent too; it always was.

## v0.13.2

- **Search takes about half the time in a large brain**, with the same results in the same order. Measured with 60 searches
  agents had made, in a brain of 69 000 pages on a small server shared with other programs: half of them took 1.2 seconds
  or more, and now 0.6 to 0.7; one in twenty took 2.1 or more, and now 1 to 1.5.
  - Only the pages with enough of the words to go among the results are ranked. The text index says which, so of some
    17 000 pages with some word, about 2 000 are read.
  - The words of a search are worked out once, and not again for each question to the database.
- **With search by meaning on, a place counts among all the results** also in a brain where not all is read at once: the
  order, and what is said to be left out, could change a little with more than 4 000 pages that had some word.
- Of a search with more than 24 words, pages that only have the commonest are given newest first, also in a large brain.
- A word of 682 characters of three bytes, and no other length, answered `500`.
- A search in all your brains while one of them is deleted is written once in the trail of the others, not twice.

## v0.13.1

- 👷 GitHub runs the tests of functions only, in minutes (#87)

## v0.13.0

The web, where people decide.

- **The version is always in sight, and a new one is one button away.** The foot of the side bar says which version runs, on
  every screen and to everyone; when a newer one is published it says so there, and leads to what changes and, for an
  administrator, to the button that installs it. The installer now asks whether you want that button (yes unless you say no),
  after saying what it needs: a container that controls Docker. Already installed? The page gives the one command:
  `sh rsc-brain.sh web-updates enable`. A page left open during an update offers to reload.
- **A change of many pages is read part by part.** It opens with what it did («40 new pages · 10 pages edited»), an index
  with how many lines came and went in each part, and the decision always at the foot of the screen. Long parts start
  folded, a new page reads as the page it will be (or as it was written, one click away), and what you looked at is
  remembered in that browser. `j` and `k` go from part to part, `v` marks one as seen and `d` goes to the decision; no key
  keeps or undoes. A
  change of 50 pages that filled 71 screens opens in fewer than six.
- **Nothing is decided unseen.** What the reading of a page does not show (metadata, comments, links nobody uses, the title
  of a link, what follows the language of a block) is told line by line beside it, before a person keeps or approves it.
  There, links say where they lead and their title, and characters nobody sees are written out, as `[U+200B]`. A change to a page the same
  proposal creates shows its text too.
- **Several changes are kept at once.** In Review later, choose some, or all that wait, and keep them together after the
  screen says what that means. `POST /v1/brains/:slug/wiki/changes/keep` does it for a curator signed in to the web, up to
  500 at a time; a key never can. A row says how many pages a change created or edited and names three at most.
- **A big wiki opens by its areas.** Over 1500 pages, the map shows the first part of the addresses with how many pages
  each holds, the last written first, in one short answer (`GET …/wiki/map?areas=1`); its filter looks through every title
  and address. The graph of such a wiki draws its 60 largest groups, by their name, and the list has them all.
- **Seven entries in the side bar of a brain, not twelve.** To review holds Proposals and Review later; Wiki, its pages,
  decisions, graph and log; Health, Memory use. Every address stays as it was. Search is in the side bar, and What the
  words mean in the menu of your account.
- **Bigger to read**: 16 px for what is read and 14 px for what goes with it (14 and 12 before), controls of 36 px, and
  the same space under the explanation of every page.
- **A session goes by what it did**: the title of the last thing it wrote, when a run or a key gave it only a role or no
  name (`headline` in the API). The sessions of one run go together, and «without summary» is said once and is no warning.
- **Metadata a tool wrote at the start of a page is not read as its title**: it waits folded under the text. What is
  stored does not change.
- **What was kept can be undone in the web**, from the change itself; before, only over the API.
- **Going back returns to where you were**: the same place of the list, with the rows it showed and what you had chosen.
- In a proposal, `a` goes to «Approve all» and Enter approves; before, that key alone approved it.
- Enter right after a pause while typing in Search no longer sends the same words twice.
- Home counts everything that waits for you, proposals and changes. A brain that holds pages no longer shows the first
  steps, only a line if no agent is connected. Proposals shows only the states that have any.
- The list of pages takes `unreviewed=nobody`: those neither a person nor an agent has read.
- Each part of a change says the title of its page (`title`), and the list of changes when it was read (`asOf`).

## v0.12.1

- **One key can no longer hold up the search of everybody.** Four searches of the same caller run at once, by the API, MCP
  and the web, the start context and the pack to compile included; the rest wait their turn in order, 20 seconds at most,
  and then get `503 busy`. With 60 of the longest searches at once from one key, in a brain of 60 000 pages, another key
  waited 11 seconds for an ordinary search and now waits 0.1 to 0.3. Nothing changes for who sends four or fewer. A caller
  is a key, a person in the web over all the sessions, a connected app, or each person a service works for.
- **A purge of wiki text no longer reads again all that is left every 500 rows**: with 60 000 pages and 200 000 events it
  takes 2 seconds, and took 19.
- **Deleting a large brain takes seconds, not minutes.** For every page that went, the database read whole tables looking for
  what pointed to it. A brain of 21 881 pages takes 2 seconds on a laptop, where it took 40, and one of 60 000 pages with
  120 000 entries and their memory of use, 7. The other brains are read and written as always meanwhile; what is asked of
  the one that goes waits, and is then told that there is no such brain (a read got a `500`); a search in all your brains
  goes on in the others. The update adds the indexes:
  less than a second, and 11 MB in a brain of that size.
- A save of a step that says what it used no longer locks the same steps of other jobs.

## v0.12.0

- **Search finds numbers as they are written.** `18/2026`, `12.3`, `7 bis`, `v0.9.0` or `INV-2026-014`, whole or by their
  parts; before, anything under three characters was dropped and `18/2026` matched nothing. `30º`, `30è` or `3rd` find
  the number, and `m²` is `m2`.
- **What is left out and quoted phrases read a number as it is written**: `-2026` leaves out 2026, `"7a"` is not `7`, and
  a text with `-32601` is not left out by `-32601`. A minus with one or two characters (`-20`) is still a number.
- **A search leaves out four quoted phrases at most** (`-"…"`); with more it is refused and says so (`400`). Single words
  (`-word`) have no such limit.
- **Catalan is read like Spanish and English**: `sancions` finds `sanció`, with accents or without them, and the words
  that only join others no longer count. What was found before is still found.
- **Rare words and titles first, without any extension.** Each word weighs by how rare it is in the brains searched, the
  title counts most, and more of the words wins over one repeated; when a question comes among other things, its words
  count more. Measured on a made-up company wiki of 60 000 pages with 280 fixed searches (`scripts/search-quality.ts`):
  the page looked for is among the first five in 92 % of them (34 % before) and the first in 83 % (15 % before), and 95 %
  of the long questions answer in about 0.3 seconds (0.8 before). With 240 other questions, drawn when all was done, 82 %
  (18 % before) and 62 % (8 % before). The start context of a task and the pack to compile find their pages the same
  way.
- **What a search leaves out is said.** When something superseded, expired or stale would have been on the page of
  results, `leftOut` says how many, in which state, how to ask for them, and names the best three with what is in force
  in their place. `mem_search` takes `include` too, and the search of the web shows it.
- **`brain_pages`: list and count.** A new tool, and `GET /v1/brains/:slug/wiki/list`: every page that meets some
  filters, with the exact total and by parts. A search gives only the best matches. The filter by words of the list of
  pages and of the graph no longer minds accents nor the kind of apostrophe.
- **A purge of wiki text takes away its start too in the names cut from it**: the proposals that wrote or proposed it, and
  the lines of the log and the labels of the activity about them and about the page. Anywhere else only the exact words
  go, as before: see DOCS for what it finds and what it does not.
- **A page's title holds up to 700 characters** (200 before), as the titles of rules need. The page shows it whole; lists,
  the map, the graph, the results of a search and what links to it show its start, and the whole of it on hover. In a
  search its first 200 characters count as a title and the rest as text. The titles of entries, and what a proposal is
  called, keep their 200: when a contributor makes a page with a longer title from the web, both take the address of the
  page, and the note has the title in its text. A copy or an export with longer titles does not go back into an older version.
- With `pg_search`, results keep being ranked by BM25. Its stemmers have no Catalan: see DOCS, "Better ranking with
  optional extensions".
- **The update takes longer than others** in a large brain: it fills the search columns of every page and entry again,
  during the maintenance. 60 000 pages took 80 seconds on a laptop, and four minutes on the same one busy with other
  work. No text, revision or date changes, and no text stops it: one with too many different words to be read in every
  way is read in fewer.
- Saving under the topic of an entry by who may not change its dates leaves the date to review it as it was too, unless
  it has passed, as 0.11.0 did with the date it lapses. And a save under a new topic no longer reads every entry of the
  brain to say whether that topic was forgotten.
- `markdown-it` 15.0.3: a page with one very long link definition no longer keeps the browser of who reads it busy.
- A cursor the list did not give is refused (400) in every list, also with characters the database does not take; it gave
  a 500.

## v0.11.0

- **The brain learns what helps.** Every time an agent is shown an entry or a page (context, search, a read), the
  brain keeps a line of it. Each entry and page starts at 1 for and 1 against, and what agents report moves it:
  used and useful count for, shown and not used and misleading count against. One session (or one run of a service)
  counts once per item and per day, with caps, so no one can push an item by repeating. Nothing ranks by it yet:
  this release only gathers it.
- **Closing says what was used.** `mem_session_summary` and `POST /v1/sessions/:id/summary` take the lessons the
  session takes (up to 20, saved as entries), what it used and what misled it (with a note). Empty lists are fine;
  each item is accepted or refused on its own. With `used` (even `[]`), what was shown and not used counts as
  unused.
- **Rating while working.** `mem_rate` and `POST /v1/brains/:slug/ratings` rate one item the session was shown as
  useful or misleading (a misleading rating needs a note; secrets in it are struck out). What was
  forgotten since answers as what was never shown.
- **The same is the same.** A save equal to an active entry of the same type but for case, repeated spaces, the marks of
  a list and the full stop that ends a line is absorbed: the existing entry counts one more repetition,
  and a reinforcement when it comes from another key than the one that wrote it (once per account and day). Any other
  sign makes another entry: `No, use it` is not `No use it`, nor `C#` `C++`. Its days start again, as those of the new
  save would, and the receipt says until when; a date set by hand moves only for its author or a curator, and the
  same text from anybody else is saved apart. Saving under its topic revises the text for anybody and leaves such a
  date as it was, unless it has passed; the receipt says until when.
- **Close in meaning is told, never merged.** With search by meaning on, a save that looks like an entry is saved all
  the same and its receipt names that entry (`similar`, `why: meaning`; a lesson of a close says it too): it may say
  the same or the opposite, so the agent relates them, corrects one or uses it.
- **Using renews.** An entry used in ordinary work starts its days again (see "How long entries last").
- **Memory use.** A curator's screen (`/b/:slug/memory`, `GET /v1/brains/:slug/memory/health`): how much of what
  agents were shown they used, by type, by way in and by origin, week by week; sessions that closed without saying;
  the most used; what misled, with who said so and links to correct, edit or forget it; what lapses soon. Every entry
  and page shows how agents rated it (`GET /v1/brains/:slug/items/:id/evidence`: a curator sees every line and the
  counts; anyone else only the lines of their own sessions, and a short key only its own).
- **Silence notice.** When sessions of ordinary work kept closing for 7 days and none said what it used, each curator
  of the brain is told, at most once a week, never in the brain's first 7 days.
- **Runs and work for service clients.** A short key (`POST /v1/keys/short`) can carry the run it belongs to and its
  kind of work (`task`, `compile`, `sleep`): the steps of one run count once, and maintenance never counts.
- **Forgetting forgets the evidence.** Purging an entry removes its lines and empties the notes that quote any version
  of it; so does purging a page with no revision left, and deleting a brain. A note that waited for a purge is refused
  (`409 purged_meanwhile`): it may quote what is gone.
- **The lists that find a page or an entry take only what you choose.** Enter takes the one marked on the screen, passing
  by a field with Tab adds nothing and changes nothing of what was picked, and Ctrl or ⌘ Enter always saves.
- **Reviewing is not using.** A change an agent keeps (`brain_keep`) moves no count.
- The update fills the new counts for what exists (every entry and page at 1 and 1; an old repetition is not
  evidence). It took about 6 seconds on 100 000 entries.

## v0.10.0

- **An agent you trust can review «Review later».** A key a curator let write to the wiki now also keeps a change, over
  MCP (`brain_keep`) and the API, with a reason. It is the permission that already lets a key write, decide proposals
  and undo: there is no new one to give, and **the keys that have it today can keep changes after this update**. Take
  it back in Profile and it stops at the next request.
- **Never its own.** A key cannot keep a change its own account made or proposed, nor one that puts back (an undo, a
  revert) a version its account wrote or one that still carries text of its account no person has reviewed
  (`own_change`). An agent with a token of yours keeps what a service account such as RSC Factory changes, and not what
  your other agents change with your tokens.
- **Only what it read.** Reading a change gives a fingerprint and keeping sends it back. If the change or a page it
  touched is not the same any more, nothing is kept and the answer brings what is there now (`change_changed`).
- **A change shows all it changed.** Besides the text: title, summary, type, tags, status, sources, links and address,
  before and after, in the web, the API and MCP (`fields`). Before, a change of only the title said nothing of it.
- **An agent's review is never a person's.** The page says **Reviewed by the agent …** with why and when, Review later
  has a **Kept by an agent** tab, and the API, MCP and both exports say it too (`reviewedByAgent`, `agentReview`,
  `kept_by_agent`). `unreviewed` still means no person has seen the page. A curator can keep the change as well, and
  then it counts as a person's, or undo it as before.
- Over MCP, a conflict now brings what is there now with the error, as the API does, when it fits in the answer.
- **A long change can be read whole.** A change longer than one answer comes in parts (`changeChunk`), as large reviews
  and maps do, over MCP and the API, and the web puts them together. Before, it came cut and the web could not open it.
- The comment of an undo can have the 4000 characters the API says. Over about 2600 it failed. A purge no longer fails
  either when its mark makes a stored reason or comment longer than it may be.
- Reading a change whose text was purged no longer fails.
- Purging a proposal now reaches the undos of its undos: their comments, their corrections, their lines in the log and
  the activity, and why an agent kept them. The update also joins the undos made before it to their proposal. **If you
  purged a proposal with an earlier version and its change had been undone more than once, purge it again**: v0.9 could
  leave its title and the comments of those undos, and a second purge now takes them away. Importing an export of an
  earlier version joins them too, when the export leaves no doubt about which proposal an undo comes from. A brain you
  had already imported before this update is not joined, and a second purge does not reach those undos there: import its
  export again into a new brain, and purge there.
- A purge of a proposal takes away only the corrections its return and its undos wrote. One a person wrote by hand that
  just names it among its references stays.
- **Purging a revision takes it off the page, wherever it came from.** If an earlier purge had left the page with that
  revision, the page kept showing it. Now it goes back to the last one left. Every other revision with
  the same title, summary and text goes too when what you purge is in them, also one an undo or a revert put back. If it
  was only in a tag, a source or a reason, the others stay. The revision you name always goes, and when it is the one on
  the page, the page goes back to the last one left. The answer lists every revision purged.
- An undo sent before a purge that is still waiting for its turn is refused, so its comment does not bring the text back.
- Purging a page no longer empties the wrong operation of a proposal when the revision purged was that of an undo.
- Importing a folder with a review date no database can keep says which page has it, instead of failing.
- An export with a date outside the years 1 to 9999, or an endless one, is refused wherever the date is. Before, some came in
  (when an entry is reviewed or lapses, the log of the wiki), and those pages answered with an error from then on.
- **Many refusals at once no longer stop the server.** Ten or more refused requests at the same time could leave every
  request unanswered until a restart. Whoever may not do something is now told at once, without waiting for others.
- **When the server is too busy it says so, and `busy` means nothing was saved.** A change that waits 15 seconds for its
  turn to write in a wiki, or any request that waits 20 seconds for a free connection, gets `503 busy` with
  `Retry-After`: send it again. And a change that was saved is no longer answered with an error because the server got
  busy right after, or because its mail could not go: an invitation is made, its link is in the answer, and it says that
  the mail did not go.
- What this version does not change: a very long import or purge (thousands of pages, about a minute), or many large
  changes sent at once, can still make everyone else wait or get `503 busy` while they last, and the health check answer
  503. The server recovers by itself when they end.
- Reading a page no longer waits for a purge of its brain to end, as long as the server has a connection free. Deleting a
  brain, relating two entries, editing entries or closing sessions while others write no longer fails now and then.
- **If you turned on the second factor with a double click, check in Profile that it is on.** Two requests at once both said
  it was on and left it off. Now it is on, and both say so. This was so in earlier versions too.
- **A sign-in that could not be done no longer uses up the code of the second factor.** When the server was too busy, or
  failed, right after the code was read, the next try with the same code said it was wrong and counted as a failure. The
  same for changing the password, downloading the installation key and reconnecting RSC Factory. Restoring a copy cannot
  be done together with the code: if the server is too busy then, the answer says that the code was used and to wait for
  the next.
- After the wait for five wrong tries, typing the password first and the code after it no longer starts another wait.
- **Text goes to a provider of meaning search only where the warning was accepted for.** While the address or the key of the
  provider in use was being changed, some text could go to the new one before anyone accepted it. Where it sends is now
  compared with what was accepted right before every send.
- Meaning search no longer stays unavailable until a restart when the server could not read its provider once.
- Removing somebody while an app of theirs renews its access no longer fails now and then.
- Importing a file made on purpose, small but with thousands of rows of one page, no longer stops the server while it is
  read.
- Search no longer stays without its extensions (BM25, pgvector) until a restart when the server was busy the first time
  it looked for them.
- The activity reads a name with a colon or quotes in it for what it is, not as part of the title.
- A decision refused because the proposal changed no longer names a forgotten source to a key of a contributor.
- Keeping or undoing a change in the web while an administrator purges a page of the same brain no longer fails: one
  waits for the other.
- An import keeps an agent's review as an agent's, named «(imported)», never as a person's; the readable export too.
- Picking an entry or a page by its words: Enter or Tab pressed before the answer came could take one of the list before.
  Now nothing is taken until the list is that of what you typed.

## v0.9.0

- **Connect once for all your brains.** The sign-in page has **All my brains, including ones I create or join
  later** (off by default): the connection then reaches every brain you are a member of, now and later, never more
  than your role in each. Leaving a brain or a removed account takes it out of reach at once. The sign-in and
  consent pages speak Spanish. The standard sign-in never creates brains: `brain_create` needs a personal token.
- **New page in the web.** Write a wiki page by hand. A curator's goes straight in. A contributor's goes in as a
  proposal: in a brain that applies changes at once it is in the wiki and waits in the curators' Review later; with
  Ask first it waits in Proposals. The page is checked before anything is saved.
- **What the words mean.** One screen, from the side bar and the keyboard help, says what journal, proposal, Review
  later and the other words are, with a link to a guide of the web, now also in Spanish.
- **A repository with no remote finds its brain** through a `.rsc-brain` file at its root holding the brain's
  address. The file counts only when the repository has no remote; with one, the linked remote decides.
  `brain_resolve` takes the address in any case, or the name when only one of your brains has it.
- **The Spanish web is Spanish throughout**: log lines, the connection kit, audit details, page history, plurals,
  and messages from the server. Review later says a change came from the web, or with which key.
- **One rule for times.** Every screen shows times in your browser's time zone, as the audit does; dates without a
  time (review, expiry) keep their day everywhere.
- A local install warns, where you invite people, that its links reach nobody else, and says how to move to a server.
  Settings › Repositories explains `.rsc-brain`. Review later explains itself to people who are not curators.
- After a failed rollback, the launcher tells you to confirm a restore with the name the web shows, which an older
  image also accepts. An unknown brain, a brain you are not in, and a brain your key was not given get one answer,
  which says to sign in again first.

## v0.8.3

- ✨ feat(wiki): an index and a batch read to keep a copy of the wiki (#79)

## v0.8.2

- Fix proposal filters for applied, partially applied and stale changes in HTTP and MCP (#78)

## v0.8.1

- Requeue compiled entries when their topic content changes (#75)

## v0.8.0

- **Agents' changes apply at once, with an undo.** A proposal no longer waits by default: each part applies as soon as
  it is sent and enters **Review later**, where a curator keeps it or undoes it, whole or in parts. When nothing
  changed since, an undo puts each page back exactly as it was. When anything did (an edit, a link to or from the page,
  a move), the undo is refused whole and says what and who; the curator can then undo a page's own text, status and
  links over it, and the links other pages made stay. Nothing a person did later is lost silently.
  The receipt says what applied, what waits and what came back to redo.
- **Curators are told.** After the update each curator sees a notice once per brain: the wiki now applies agents'
  changes at once, with undo, and where to change that. The brain's audit records the switch.
- **Going back to Ask first.** Settings → Memory → "When agents change the wiki" → Ask first: every change waits in
  Proposals for a curator, as before.
- **What still waits.** Parts on a **protected** page (a curator's switch on the page), parts against a person's
  correction, and every part in a brain set to Ask first wait for a curator or a key with the wiki write permission.
- **Unreviewed pages.** A page an agent changed and no person looked at carries an "Unreviewed" mark in the page, the
  wiki map (with a filter) and search, until it is kept or edited by hand.
- **Entries expire by type.** Steps, attempts, summaries, notes and learnings leave search and context after a number
  of days without use; decisions, facts, preferences and corrections never do. Each brain sets its own days in
  Settings → Memory. Nothing is deleted, pinned entries and entries a current page cites stay, and the clock starts
  at the update for entries written before it.
- MCP: `brain_changes` and `brain_undo`; new descriptions for `brain_propose` and `brain_decide`.

## v0.7.15

- Fix web search, graph communities, proposal review and known debates (#72)

## v0.7.14

- Lossless readable-export round trip, and redact a password said in a sentence (#71)

## v0.7.13

- MCP: validate tool arguments, one list of entry types, documented ops, compact review, tools by permission (#70)

## v0.7.12

- Add Spanish localization and fix sidebar overflow (#63)

## v0.7.11

- ✨ feat(graph): add an optional hologram look to the wiki graph (#65)

## v0.7.10

- Keep inline code in imported page summaries and skip leading quotes (#69)

## v0.7.9

- Advertise the journal entry types MCP agents can write (#68)

## v0.7.8

- Activity: the quiet sessions start clear of the list above (#67)

## v0.7.7

- Web fixes from the outside design review, and clearer dark theme (#66)

## v0.7.6

- ✨ Redesign the web app: one sheet, IBM Plex, light, dark and high contrast (#61)

## v0.7.5

- Keep direct pushes from blocking the next Brain release (#62)

## v0.7.4

- fix: add MCP caching hints so modern clients accept tool lists (#57)

## v0.7.3

- Publish Brain automatically after every merged pull request (#60)

## v0.7.2

Large wiki maps now load completely in the web, including every group, summary and tag.
The API and `brain_map` return large maps in parts and check that the map stays consistent
while the client reads them. Small maps still load in a single request.

## v0.7.1

Review and approve linked pages and large maintenance proposals reliably.

- New pages that link to each other can be approved together. Later unlink, status and merge operations
  keep their effects; moves wait for their source, and supersedes links keep their operation order.
- Large proposal reviews load completely in the web, including a single large edit and its old base.
  The API and `brain_review` return bounded parts with a snapshot; a change during loading asks the
  client to restart. Small reviews keep their ordinary response.
- An incomplete server reply now shows a recoverable error in the web instead of leaving the page loading.
- A popover or tablet side bar can be dismissed as soon as it opens, including with Escape.

## v0.7.0

A trusted agent clears the queue of proposals without opening the web.

- **Deciding proposals with a key.** A key a curator let write to the wiki of a brain can also decide its
  proposals, by MCP (`brain_review`, `brain_decide`) or the API, with the same four choices as the web: approve
  it all, approve part and send the rest back with a comment, correct an operation and approve, or send it all
  back. It reads the same review a curator sees first, and only what it read is approved: if the proposal
  changed, nothing applies and the current review comes back. Repeating a decision with the same request key
  decides once.
- **Who decided, with which key.** The log and the activity say a proposal was decided by its key's owner with
  that key. The agent that proposed gets the comment as a correction, whoever decided.
- **The queue to decide.** `brain_proposals` lists everyone's proposals with `"mine": false`.
- Without the permission, a key still cannot decide, and taking the permission back counts from the next
  request, even between reading a proposal and deciding it.

## v0.6.0

Trusted agents keep the wiki up to date by themselves, and search puts the right page first.

- **Writing to the wiki directly.** A curator can let one key write to the wiki of their brain, on the token
  in the profile, when making it or later. Its changes apply at once, each with a revision and a line in the
  log that says which key wrote it, and are undone like any other. Without the permission, an agent proposes
  as before. The curator takes it back at any time, and it counts from the next request.
- **Warnings with every change.** Proposing, writing or just checking a change answers with what it would
  leave incoherent: a title almost the same as another, a link to nowhere, a page left with no links, a stale
  page or an open contradiction touched. And with the pages linked to it, for the agent to read. Warnings
  never block.
- **A daily cleanup.** When nobody cleaned a wiki in a day and its health has problems, the agent that starts
  work there is asked to clean it, with the report. This replaces the reminder every so many approvals; the
  Health screen says when the last cleanup was.
- **Better search order.** With the optional `pg_search` extension, results are ranked by BM25: a rare word
  counts more than a common one, and a word in the title more than in the text. With search by meaning on,
  words and meaning are mixed so a result found both ways comes first; the optional `pgvector` extension
  works out closeness. Without them, search works as before.
- **Copies with the standard tools.** A copy made with `pg_dump` now restores whole with `pg_restore` into a
  new database.

## v0.5.0

The graph is a flat, living picture you can take in your hands.

- **Pages you can move.** The graph lies flat and settles by itself: linked pages pull together, the rest
  spread out, and then it rests. Drag any page and its neighbours follow it; let go and it finds its place
  again. Drag the background to move the picture; the wheel, a pinch or the buttons zoom, Fit brings it all
  back.
- **Coloured by community.** Pages that link a lot to each other form a community, each in a colour of its
  own, with its most linked page as its name. The Communities panel at the right lists them, biggest first,
  with how many pages each holds: untick one to hide it, or use Select all. The panel folds away.
- **No words in the way.** The canvas is dots and lines only. Point at a page to see its title and address
  beside it, with its links lit up. Click it and it stays lit with its neighbours, the rest fades, and the
  inspector shows its summary, type, links and Open page in words big enough to read.
- **Pages without links around the edge.** They sit evenly on a ring around everything else, in their own
  grey, listed as No links.
- **Calmer.** No more turning cloud, light running along the lines or cards cycling through pages. With
  reduced motion the graph is worked out out of sight and drawn once, still.

## v0.4.1

Nothing sits against the left edge with half the screen empty.

- **Empty, error and "nothing here" screens** fill the work area, their words in the middle, instead of a small card at the left.
- **First steps** of a new brain use the whole width, the three steps side by side.
- **The wiki's map** lays each folder out in as many columns as the screen holds, instead of one long column.

## v0.4.0

A new face for the web: a canvas you can turn, in a dark style.

- **An icon rail and the full width.** The navigation is a narrow rail of icons at the left (their names on
  hover and to screen readers), and every screen uses the whole window.
- **A dark style.** Dark panels with numbered heads and a colour each, in one monospaced face (JetBrains Mono,
  served by the installation itself). Light is still there: choose it in the account menu.
- **The graph is a cloud that turns.** The wiki's pages float in three dimensions around the brain, one colour
  and one shape for each kind of page, with a legend that counts them. It turns slowly when you leave it alone;
  light runs along the links, and a card shows one page after another with where it comes from. At first sight
  each page shows only its strongest links, and the pages without links lie in a row underneath.
- **Your hands on it.** Drag to turn it, zoom past Fit and the drag moves it instead; two fingers move and
  pinch it. A touch, a key or the pointer stops it, and it turns again after a short rest. Click a page to
  open it in the inspector; the arrow keys walk from page to page.
- **Still when you ask.** With reduced motion in the system nothing moves: the cloud is drawn once, from a
  fixed angle. Nothing moves either while the tab or the canvas is out of sight.
- **List, the same as text.** Every page of the graph is also in List, a table you can sort and filter: the
  alternative for a screen reader or for anyone who prefers reading.
- **The list screens redone.** Brains, the brain's overview, the wiki, its map, history and proposals take the
  new panels: what matters first, the counts at a glance, the actions where you need them.

## v0.3.0

Update rsc-brain from its own web, and know what version is out.

- **Updating from the web, off by default.** `rsc-brain.sh web-updates enable` starts a small updater in a
  container of its own. Whoever controls it controls the server, and `enable` says so. A private repository
  needs a read-only token or SSH key given as a file.
- **The button.** Administration › Backups & system offers «Update to vX.Y.Z» to an administrator, who confirms
  with their password. One update at a time, **Try again** after a failure (at most 3 times, 15 minutes apart),
  and the page follows the update to its result. If the update cannot start, the page says what is missing and
  how to fix it. If a way back could not restore your data, the page says so and gives the steps for the
  server instead of offering to try again. An installation made by rsc-factory has no button: update it there.
- **See what is new.** `rsc-brain.sh update --check` shows the version running, the newest published and what
  it changes, without stopping anything. A private repository says so instead of claiming it is up to date.
- **Something answers during an update.** While the service restarts, a page says so (503 with `Retry-After`
  for programs) instead of a dead port.
- **Safer updates on Linux.** If Docker made the `update` folders for root, `update` and `web-updates enable`
  say the exact `sudo chown` line instead of failing and rolling back.
- **`GET /v1/health` says the version to a valid key.** Without one it still does not.

## v0.2.0

rsc-brain as rsc-factory's memory: rsc-factory can install it, set it up and work with it.

- **Installed by rsc-factory (companion mode).** `rsc-brain.sh install --companion --attach-network
  NAME --factory-url URL` joins the network rsc-factory shares as `rsc-brain`, with no Caddy of its own,
  and waits: its setup page says to finish in rsc-factory. rsc-factory's setup then calls
  `POST /v1/setup/companion` with the one-time key from the `--json` summary (`companionToken`) and
  gets the administration and its service account in one go. The call answers only while rsc-brain is
  not set up, only from the shared network, and only once. A main key lost afterwards is replaced with
  `POST /v1/setup/companion/reconnect` (the one-time key and an administrator's password).
- **What a service asks for the people it serves.** `POST /v1/access` tells a service which role a
  person has in the brains it belongs to; a service allowed to invite brings people into the brains it
  created (`POST /v1/brains/{slug}/invitations`). It only ever raises a role, never lowers one, takes
  over someone else's open invitation only when the new mail goes out, and is held to an hourly
  invitation quota (`RSC_BRAIN_SERVICE_INVITES_PER_HOUR`). Brain listings say `createdByYou`.
- **Context names what it gave.** The context an agent starts with now lists each entry and page it
  included (`items`), so the program running the agent can say which correction reached it.
- **On behalf of.** An entry an agent writes with a short key made on behalf of a person now names
  that person; older entries are filled in on update where the key still says who it was.
- **Fixes.** A role picker that could put the old role back under load, and the same race in
  sessions, corrections and the wiki log; the "Get started" command wraps cleanly on a phone.

## v0.1.0

The first release: a knowledge server for AI agents that anyone can install.

- **The journal and the wiki.** Agents write freely to a journal of entries (decisions, findings,
  notes); people approve what goes into the wiki through proposals. Search by words, and by meaning
  when a provider is set up.
- **For agents.** An MCP endpoint and an HTTP API, the standard sign-in for MCP clients, short keys
  for an agent's session, a bridge for agents that only start local programs, and a reminder hook.
- **For people.** A web to read and curate each brain: overview, journal, wiki with its graph,
  proposals, activity live, health, settings, people and tokens; an administration with accounts,
  email, meaning search, the audit, and backups & system.
- **Install in one command.** `rsc-brain.sh install` on this machine or on a server with a domain
  (HTTPS by itself), with its own PostgreSQL, an existing one, or one shared with another program.
- **Copies and restore.** Encrypted copies every day (and by hand), restored here or on another
  installation with the installation key; the key can be rotated (`rsc-brain.sh key rotate`).
- **Export and import.** A brain exported as a folder that opens as an Obsidian vault, or as a
  faithful copy; a documentation folder (or a faithful export) imported into an empty brain.
- **Update with rollback.** `rsc-brain.sh update` makes a copy first, refuses writes while it
  migrates, and goes back to the version before by itself if anything fails, Ctrl-C included. An
  update killed halfway is taken back by the next command; a key rotation
  killed halfway is finished by the next `key rotate`. Release candidates are ordered as semver
  says.
