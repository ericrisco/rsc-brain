<!-- markdownlint-disable-next-line MD041 -->
<a id="top"></a>

<div align="center">

<img width="100%" alt="rsc-brain: a brain drawn as a graph of linked notes, each region a community in its own colour, ringed by the notes that have no links yet. The memory your AI agents are missing. Kept by your team, on your server." src="docs/assets/banner.webp" />

<h1>rsc-brain</h1>

<p><strong>A self-hosted memory for AI agents, curated by the people who work with them.</strong></p>

<p>
<a href="https://github.com/ericrisco/rsc-brain/releases/latest"><img src="https://img.shields.io/github/v/release/ericrisco/rsc-brain?style=for-the-badge&labelColor=0B0F17&color=4ADE9A&label=release" alt="Latest release"></a>
<img src="https://img.shields.io/badge/MCP-Streamable%20HTTP-4ADE9A?style=for-the-badge&labelColor=0B0F17" alt="MCP over Streamable HTTP">
<img src="https://img.shields.io/badge/self--hosted-PostgreSQL-8AB4F8?style=for-the-badge&labelColor=0B0F17" alt="Self-hosted on PostgreSQL">
<img src="https://img.shields.io/badge/macOS%20%C2%B7%20Linux-8AB4F8?style=for-the-badge&labelColor=0B0F17" alt="macOS and Linux">
<a href="LICENSE"><img src="https://img.shields.io/badge/MIT-8AB4F8?style=for-the-badge&labelColor=0B0F17" alt="License: MIT"></a>
</p>

<p>
<a href="#get-started"><strong>Quickstart</strong></a> &bull;
<a href="#connect-your-agent"><strong>Connect your agent</strong></a> &bull;
<a href="DOCS.md"><strong>Full reference</strong></a> &bull;
<a href="CHANGELOG.md"><strong>Changelog</strong></a>
</p>

<br/>

<p>
Every AI agent you use starts from zero.<br/>
It does not remember the decision you made last Tuesday, the bug it already fixed twice,<br/>
or why the billing service is built the way it is. You explain it again. And again.
</p>

<p><strong>rsc-brain is where that knowledge stays.</strong></p>

<p><sub>Agents write down what they learn. People decide what becomes the record. Every agent reads it before it works.</sub></p>

<br/>

<sub><strong>WORKS WITH THE AGENT YOU ALREADY HAVE</strong></sub>

<strong>Claude Code</strong> · <strong>Codex</strong> · <strong>Cursor</strong> · <strong>OpenCode</strong> · <strong>any MCP client</strong> · <strong>any program over HTTP</strong>

<sub>Standard MCP sign-in or a personal token · a local bridge for agents that only start local programs · <a href="#connect-your-agent">per-agent setup →</a></sub>

</div>

<div align="center"><img src="docs/assets/mark.svg" width="28" alt="" /></div>

## Why it matters

Your team already pays for what its agents learn: every hour spent explaining the codebase, the client, the
incident, the convention. Today that knowledge evaporates when the session ends. rsc-brain turns it into an
asset you keep.

| Without a brain | With rsc-brain |
| :--- | :--- |
| Each session starts from zero; context is pasted in by hand | The agent reads what the team knows before it touches anything |
| What one agent learned is invisible to the next tool or colleague | Claude Code, Codex, Cursor and your own programs share one memory |
| Knowledge lives in chat histories nobody will ever search | Decisions, lessons and facts end up in one wiki, with sources |
| When a person leaves or a vendor changes, the know-how leaves too | The record stays on your server, in plain pages anyone can read |
| An agent's mistake quietly becomes "how we do things" | Every change says who made it and can be undone exactly; a change to a protected page, or against a person's correction, waits for a curator |
| Your context sits in someone else's cloud | Self-hosted, MIT licensed, no model on the server, nothing sent out unless you turn it on |

<div align="center"><img src="docs/assets/mark.svg" width="28" alt="" /></div>

## How it works

<p align="center"><img width="100%" alt="Notes stream in from several agents' terminals and settle into one orderly stack that becomes a linked graph." src="docs/assets/agents.webp" /></p>

```
 agents ──save──▶  JOURNAL  ──compile──▶  PROPOSALS  ──decide──▶  WIKI  ◀──search──  every agent
                   what they               what should             what the
                   did and learned         become knowledge        team knows
```

**1 · The journal — free to write.** While they work, agents save decisions, lessons, attempts, facts and
preferences. Every save has a receipt, a retry never duplicates, a topic is revised instead of repeated, and
secrets are removed before anything is stored.

**2 · Proposals — an agent compiles.** An agent turns the journal into typed pages with typed
links (*depends on, part of, supersedes, contradicts…*), each citing the entries it came from. They apply at once. Only
two things wait for a curator: a change to a protected page, and one against a person's correction. The curator approves
all of it, approves part and returns the rest, corrects a change, or returns it with a comment the agent reads next
time. Only what was seen can be approved: the review carries a fingerprint.

**3 · The wiki — what the team knows.** Revisions, history, an undo for every change, and a log that says who did
what. What agents write with a valid key is accepted: it waits for nobody and marks nothing. When one is wrong, a curator
undoes it from the log, whole or in parts, and a comment teaches the agent. A key a curator trusts can write to
protected pages, decide what waits and undo too, over MCP or the API. Two limits stay: what it writes against a person's
correction waits, and it does not undo a page a person corrected, nor over what was written later on a protected one.

**Memory that fades.** Steps, attempts and notes leave search and context after some days without use; decisions,
facts, preferences and corrections stay. Each brain sets the days by type. Using an entry starts its days again.

**Memory that learns what helps.** Agents say what they used and what misled them; each entry and page keeps the
count, and curators see it in **Memory use**: what is used, what is not, what misled and who said so.

**4 · Search before deciding.** Pages and journal together, accent-insensitive, in Catalan, Spanish and English, with
numbers as they are written (`18/2026`, `v0.9.0`); rare words and titles first; optional search by
meaning, also of what is said deep in a long text. What was superseded never outranks what replaced it, and what a search
leaves out is said.

<div align="center"><img src="docs/assets/mark.svg" width="28" alt="" /></div>

## Features

---

### The graph — see what your agents know

<p align="center"><img width="100%" alt="The wiki as a full-screen graph: pages as grey dots on a pale ground, pages with no links yet fainter, and the communities panel with a checkbox and count per community." src="docs/assets/ui-graph.webp" /></p>

A living picture of the wiki: pages pull toward what they link to and settle; drag one and its neighbours follow.
Communities are found in the links themselves, each named after its most linked page, and shown or hidden from a
panel. The page you pick and its neighbours light up in one colour. Pages with no links yet circle the whole brain, so what is disconnected is obvious at a glance. Hover for the title; click to read.

**[Docs →](DOCS.md#the-web)**

---

### Proposals — what needs a person, shown whole

<p align="center"><img width="100%" alt="A proposal under review: each change shown before and after, a warning that one change was written on an older revision, and the curator's controls to approve all, approve part, or return it with a comment." src="docs/assets/ui-proposal-review.webp" /></p>

A change to a protected page, or against a person's correction, waits here: shown before and after, with its reason, its sources and what it depends on. Changes written on an
older revision are flagged. Approve all, approve part, correct, or return with a comment that becomes a correction
in the agent's journal. All or nothing when it applies.

**[Docs →](DOCS.md#writing-to-the-wiki-directly)**

---

### A wiki that checks itself

<table>
<tr>
<td width="50%"><img alt="A brain's overview: pages, entries, what is not in the wiki yet, conflicts and proposals waiting, today's sessions, and five health items." src="docs/assets/ui-overview.webp" /></td>
<td width="50%"><img alt="The journal: sessions of agents and people, each with its entries and summary." src="docs/assets/ui-journal.webp" /></td>
</tr>
</table>

Orphan pages, broken links, open contradictions, stale pages the journal keeps mentioning, sources no longer
available, pages grown too long, near-duplicate titles. Whoever proposes or writes is warned before sending and
gets the neighbouring pages to check for contradictions in meaning; and when nobody has cleaned up for a day, the
next agent that saves something is asked to tidy up to three small things, once it has answered you.

Say *"do Sleep"* and your agent goes over the whole memory once: what is useful goes to pages, what is said twice is
joined, what misled somebody is corrected, and what needs a person is left on a list. It has limits, and you undo it whole.

If you curate the brain, say *"clean what is blocked too"* and your agent also does what waits for a person, for that time only
and only what you were shown. The log keeps who allowed it and with which words, and you undo it whole.

**[Docs →](DOCS.md#warnings-before-and-after-a-change)** · **[Sleep →](DOCS.md#sleep-one-pass-over-the-whole-memory)** · **[Cleaning what is blocked →](DOCS.md#cleaning-what-is-blocked-with-your-permission)**

---

### Also in the box

| Component | What it does |
| :--- | :--- |
| **[MCP server](#for-agents)** | 37 tools: resolve the brain, read context, save, search, list and read pages, propose, review, decide; each key sees only the ones it may use |
| **[HTTP API](DOCS.md#the-api-for-programs)** | The same routes for programs, with OpenAPI; each MCP tool runs the same route with the same key |
| **[Many brains](DOCS.md#people-keys-and-mail)** | One installation, a brain per product, client or channel; people invited by role |
| **[Live feed](DOCS.md#following-a-brain-live)** | Follow what agents save, search and propose as it happens |
| **[Audit](DOCS.md#audit)** | Who did what, filterable, exportable as CSV |
| **[Import & export](DOCS.md#install)** | Import a documentation folder or a vault; export a brain as readable markdown or a faithful copy |
| **[Copies](DOCS.md#copies)** | Encrypted daily copies with your installation key; restore and update with a rollback point |
| **[Search by meaning](DOCS.md#search-by-meaning-optional)** | Optional, off by default; you choose the provider and what is sent |
| **[Faster search by meaning](DOCS.md#faster-search-by-meaning-with-pgvector)** | `pgvector`, when your PostgreSQL has it |

> **Every command, setting, route and operation: [Full reference →](DOCS.md)**

<div align="right"><a href="#top">Back to top</a></div>

<div align="center"><img src="docs/assets/mark.svg" width="28" alt="" /></div>

## Get started

### Install

rsc-brain runs in containers on macOS or Linux; you need Docker with Compose v2 and git. Download the launcher
of the [latest release](https://github.com/ericrisco/rsc-brain/releases/latest), check it against the SHA-256 in
its release notes, and install:

```sh
curl -fsSLO https://github.com/ericrisco/rsc-brain/releases/latest/download/rsc-brain.sh
shasum -a 256 rsc-brain.sh            # must match the release notes
sh rsc-brain.sh install --local       # PostgreSQL included; the web opens on http://localhost:8090
```

Open the address, make the administration account, keep the installation key it shows you, and say whether search may use meaning (you can leave it for later).

**`--local` is for you alone.** Nobody else can open `localhost`, so invitations made there reach nobody. For a
team, install on a server with a domain: `install --domain brain.example.com` puts Caddy and HTTPS in front.
Started locally and want to move? [From this machine to a server →](DOCS.md#from-this-machine-to-a-server)

> **Every install option — an existing PostgreSQL, sharing it with rsc-factory, updates, copies, uninstall: [Install →](DOCS.md#install)**

### Connect your agent

Each agent connects with the standard MCP sign-in (the browser opens once) or with a personal token. The web's
**Connect your agent** page gives the exact block for each one.

| Agent | Connect |
| --- | --- |
| Claude Code | `claude mcp add --transport http rsc-brain <address>/mcp --scope user` then `claude mcp login rsc-brain` |
| Codex | `codex mcp add rsc-brain --url <address>/mcp` then `codex mcp login rsc-brain` |
| Cursor | `{"url": "<address>/mcp"}` in `.cursor/mcp.json` |
| OpenCode | a `remote` server in `opencode.json` |
| Agents that only start local programs | the bridge: `rsc-brain bridge --url <address>/mcp` |
| Your own program | the HTTP API with a token |

Then ask your agent: *"What does this brain know about X?"* At the end of the session: *"Save what we learned."*

The sign-in shares the brains you tick. Tick **All my brains, including ones I create or join later** to not sign in
again when a new brain appears; otherwise run `claude mcp login rsc-brain` after creating one. A repository with no
remote finds its brain through a `.rsc-brain` file at its root holding the brain's address (the file counts only
when there is no remote).

> **Tokens kept out of shared files, the bridge, and the Claude Code reminder hooks: [Connect your agent →](DOCS.md#connect-your-agent)**

<div align="right"><a href="#top">Back to top</a></div>

<div align="center"><img src="docs/assets/mark.svg" width="28" alt="" /></div>

## For agents

On connecting, an agent receives a short protocol: **resolve its brain, read the context, search before deciding,
save as it works, never save secrets, close with a summary.** A key sees only the tools it may use: 15 to read
for every key; 28 with read + write (33 for a curator, who also sees `brain_changes` and the four to clean what is blocked;
34 when the person may create brains and uses a personal token: the standard sign-in never creates brains); all 37 only when
a curator let the key write to the wiki. [The rule, tool by tool →](DOCS.md#agents-over-mcp)

| Intent | Tools |
| --- | --- |
| Find the brain and start | `brain_list` · `brain_resolve` · `mem_context` · `mem_session_start` |
| Save what was learned | `mem_save` · `mem_update` · `mem_suggest_topic` · `mem_relate` · `mem_forget` |
| Close the session (what was used, what misled) | `mem_rate` · `mem_session_summary` · `mem_session_end` |
| Search and read | `mem_search` · `mem_get` · `mem_timeline` · `brain_page` · `brain_pages` (list and count) · `brain_neighbors` · `brain_map` |
| Keep the wiki healthy | `brain_health` (what to fix, how, and what is safe without asking) · `brain_health_ok` (with the permission) · `brain_health_done` · `brain_compile_pack` · `brain_check` |
| Go over the whole memory (Sleep) | `brain_sleep` · `brain_sleep_done` |
| Clean what waits for a person, when they say so | `brain_cleanup_list` · `brain_cleanup` (the key of a curator) |
| Change the wiki | `brain_propose` · `brain_proposals` · `brain_withdraw` · `brain_write` (with the permission) |
| See and undo what applied | `brain_changes` · `brain_undo` (with the permission) |
| Decide proposals | `brain_review` · `brain_decide` (with the permission, or in a cleanup) |
| Make a new brain | `brain_create` (with a personal token) |

**A useful entry is specific.** What was decided and why, what was tried and failed, the fact and where it came
from, with a topic (`billing/stripe`) so the next save on the same subject revises it instead of repeating it.

<div align="right"><a href="#top">Back to top</a></div>

<div align="center"><img src="docs/assets/mark.svg" width="28" alt="" /></div>

## Documentation

| Topic | Where |
| --- | --- |
| Install, update, copies, uninstall | [DOCS.md › Install](DOCS.md#install) |
| Using the web: each screen, for curators and people who do not code | [DOCS.md › Using the web](DOCS.md#using-the-web) |
| The web, for developers | [DOCS.md › The web](DOCS.md#the-web) |
| From this machine to a server | [DOCS.md › From this machine to a server](DOCS.md#from-this-machine-to-a-server) |
| People, keys, mail | [DOCS.md › People, keys and mail](DOCS.md#people-keys-and-mail) |
| Writing to the wiki, deciding with a key, warnings, cleanup | [DOCS.md › Writing to the wiki directly](DOCS.md#writing-to-the-wiki-directly) |
| MCP, standard sign-in, connecting agents | [DOCS.md › Agents over MCP](DOCS.md#agents-over-mcp) |
| The HTTP API, live feed, audit | [DOCS.md › The API for programs](DOCS.md#the-api-for-programs) |
| Behind a proxy, in a container | [DOCS.md › Behind a reverse proxy](DOCS.md#behind-a-reverse-proxy) |
| Development | [DOCS.md › Development](DOCS.md#development) |
| What changed in each version | [CHANGELOG.md](CHANGELOG.md) |

> Status: early development.

<div align="center"><img src="docs/assets/mark.svg" width="28" alt="" /></div>

## The rsc family

rsc-brain is one of three projects that work together:

| Project | What it is |
| --- | --- |
| **[rsc harness](https://github.com/ericrisco/rsc-harness)** (`npx @ericrisco/rsc`) | Sets up your coding agent for a project: skills, working methods, and a per-project memory kept as plain markdown in the repository's `02-DOCS/`. |
| **rsc-brain** (this repository) | The memory several agents and people share across projects, on your server, curated by people. |
| **rsc-factory** | Not public yet, private beta. |

### rsc-brain and the rsc harness together

They keep different things. What belongs to one project (its decisions, specs, how it is built) lives in that
repository's `02-DOCS/`, where the harness puts it and the code review sees it. What crosses projects or is about
people (how the team works, what a client asked for, a lesson that applies everywhere) lives in rsc-brain, where
every agent of every project can read it. There is no automatic sync between the two today: an agent saves to
rsc-brain when you ask it to, or when its instructions tell it to.

<div align="center"><img src="docs/assets/mark.svg" width="28" alt="" /></div>

## License

MIT. See [LICENSE](LICENSE).

<div align="center">
<img src="docs/assets/mark.svg" width="56" alt="" />
<br/>
<sub><strong>rsc-brain</strong> — what your agents learn, kept.</sub>
<br/><br/>
<a href="#top">Back to top</a>
</div>
