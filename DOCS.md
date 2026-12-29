<a id="top"></a>

# rsc-brain — full reference

Every command, setting, route and operation of rsc-brain. Start with the [README](README.md) for what it is and how to get going.

## Install

rsc-brain runs in containers, on macOS or Linux. You need Docker with Compose v2 and git. One
command installs it; it checks what it needs first and changes nothing when something is missing.

Download the launcher of the latest release, and check it against the SHA-256 the
[release notes](https://github.com/ericrisco/rsc-brain/releases/latest) give for `rsc-brain.sh` before you run it:

```sh
curl -fsSLO https://github.com/ericrisco/rsc-brain/releases/latest/download/rsc-brain.sh
shasum -a 256 rsc-brain.sh      # Linux: sha256sum rsc-brain.sh; it must match the release notes
sh rsc-brain.sh install --local
```

A given version is at `releases/download/vX.Y.Z/rsc-brain.sh`. `--repo` installs from another address git can
read (an SSH address, or HTTPS with git's credential helper; never a token in the address), and `--image`
from an image you already have.

It fetches the latest published version, builds its image, starts it with its own PostgreSQL and
tells you the address. It only writes in its own folder: an empty folder, or one that holds only
your `compose.override.yaml`; it refuses any other (a clone of this repository, say). Open it to finish the first-time setup, where you make the administration
account. `sh rsc-brain.sh help` lists every command and option.

### On this machine

`install --local` publishes the web on `http://localhost:8090`, on this machine only (`127.0.0.1`). It is
for you alone: nobody else can open it, so an invitation link you make there reaches nobody (the web says so
when you invite). For a team, install on a server with a domain (below); to take what you have here with you,
see [From this machine to a server](#from-this-machine-to-a-server).
`--port N` picks another port; when the port is taken, the installer offers the next free one (or,
with `--yes`, stops and says which to pass). The installation lives in `~/rsc-brain` (`--dir` moves
it): its settings in `.env`, the copies in `backups/`.

### On a server with a domain

```sh
sh rsc-brain.sh install --domain brain.example.com
```

Point the domain at the server first. Caddy runs in front of rsc-brain on ports 80 and 443 and gets
the HTTPS certificate by itself (Let's Encrypt), and renews it; there is no certificate step. The
installation lives in `/opt/rsc-brain`. rsc-brain believes the forwarded headers only from Caddy's
fixed address in the installation's own network.

### An existing PostgreSQL

PostgreSQL 17 or newer, with the `unaccent` extension (it comes with PostgreSQL). Give the installer
either a database that is for rsc-brain alone, or an administration login it uses once to make one
(a role that is no superuser and a database only that role may connect to). Each goes in a file, or
on the standard input with `-`; never on the command line.

```sh
sh rsc-brain.sh install --local --db existing --db-url-file db-url.txt         # a database for rsc-brain
sh rsc-brain.sh install --local --db existing --db-admin-url-file admin-url.txt # let it make one
```

Inside the container, `localhost` is the container itself: a PostgreSQL on this machine is
`host.docker.internal`. The installer refuses a PostgreSQL that is too old or lacks `unaccent`,
before it makes anything.

### Sharing PostgreSQL with rsc-factory

```sh
sh rsc-brain.sh install --local --db shared --db-admin-url-file admin-url.txt --factory-db rsc_factory
```

rsc-brain gets its own database and role on the same server. Neither program can connect to the
other's database. If rsc-factory's login is a superuser, it can still reach everything; the installer
says so.

### Installed by rsc-factory (companion mode)

rsc-factory's installer can install rsc-brain next to it. It makes a Docker network both share and
calls:

```sh
sh rsc-brain.sh install --companion --attach-network rsc-shared --factory-url https://factory.example.com \
  --domain brain.example.com --trusted-proxy 192.168.210.2 \
  --db shared --db-admin-url-file admin-url.txt --factory-db rscf --yes --json
```

- rsc-brain joins the network as `rsc-brain` (`http://rsc-brain:8090` for rsc-factory) and runs no
  Caddy of its own: rsc-factory's Caddy serves its address. `--trusted-proxy` is that Caddy's fixed
  address on the network, the only proxy rsc-brain believes. With `--local` instead of `--domain`,
  the web is at `http://localhost:8090` on this machine and no proxy is believed.
- rsc-brain stays installed but not set up. Its first-time setup page says "Finish the setup in
  rsc-factory" and links there. rsc-factory's own setup makes the administration of both, with the
  same name, email and password, and the service account rsc-factory uses.
- It does that with a one-time key, `companionToken` in the `--json` summary (also in `.env`, which
  only its owner reads): `POST /v1/setup/companion` with `Authorization: Bearer <companionToken>`.
  rsc-brain answers that call only while it is not set up, only from the shared network (never
  through a proxy or from this machine), and only once: two calls at once set it up once.
- If rsc-factory loses its main key afterwards (an answer that never arrived, a restore), it gets a
  new one with `POST /v1/setup/companion/reconnect`: the same one-time key plus the email and
  password of an administrator of rsc-brain (wrong passwords wait as signing in does). It reaches
  only the account the first handshake made; the main key before, and the keys made from it, stop
  working. If an administrator removed that account, it says so (`service_removed`): reactivate it
  in Admin › People first.
- The shared network is IPv4 only: one with IPv6 on is refused (exit 2).
- It needs a PostgreSQL that is not rsc-brain's own (`--db shared` by default, or `--db existing`).
  With `--local`, also Docker Engine 28 and Docker Compose 2.33 or newer.
- Running `install` again keeps companion mode, the network and the key. An installation made
  without `--companion` does not become one.

Day to day, rsc-factory drives it (see rsc-factory's README, «Memory (rsc-brain)»):

- **Update:** rsc-factory's `update.sh` runs this launcher's `update` first, with everything under
  [Update](#update): maintenance, a copy, and the version before back if it fails. Then rsc-factory
  is not touched and its `update.sh` exits with 4.
- **Reconnect:** after a `restore`, rsc-factory's keys stop working. In rsc-factory, Administration ›
  Memory takes a new main key for the `rsc-factory` service account (make it in Admin › Service
  accounts here), or reconnects with the one-time key and your administrator's email and password.
- **Uninstall:** `sh <dir>/.rsc-brain/src/deploy/rsc-brain.sh uninstall --dir <dir>` stops it and
  keeps the data; rsc-factory's `install.sh` starts it again. With `--delete-data --confirm <name>
  --db-admin-url-file F` its database and role in rsc-factory's PostgreSQL go too (F: a superuser
  login of that PostgreSQL), and rsc-factory forgets it at its next `update.sh` or `install.sh`.
- rsc-factory fetches the newest `vX.Y.Z` tag of this repository: a version is usable as a companion
  only from the first tag that has `--companion`.

### Without questions

With every answer as an option and `--yes`, the installer asks nothing; whatever is missing is an
error that names the option giving it. With `--json`, standard output holds only a summary for
programs: `url`, `mode`, `db`, `installationKey`, `keyId`, `version` and `dir` (and, in companion
mode, `companionToken` and `internalUrl`). Exit codes: 0 done,
2 wrong usage, 3 a requirement is missing (nothing was changed), 4 it failed and put back what was
there, 1 anything else.

Running `install` again on an installation applies only what you change (the port, the domain) and
keeps its key, its passwords, its data and its copies.

### Update

```sh
sh rsc-brain.sh update                    # the latest published version
sh rsc-brain.sh update --version v0.2.0   # or that one (--image I: an image you already have)
sh rsc-brain.sh update --check            # only look: what runs, the newest published, what it changes
```

A published version is a `vX.Y.Z` tag of the repository. `update --check` (with `--json` for programs:
`installed`, `latest`, `newer`, `notes`) asks with this machine's own access, so it also works on a private
repository, stops nothing and writes nothing in the installation; it exits with 3 when it cannot say. The
web asks once a day, without credentials: on a private repository Administration › Backups & system says
«Could not check for a new version» and gives that command. It asks `RSC_BRAIN_REPO_URL` in `.env`, which
`install --repo` sets without credentials; empty, the web never asks.

The new version is fetched and built while the one installed keeps serving. Then rsc-brain goes
into maintenance: writes are refused with «rsc-brain is under maintenance, retry after N seconds»
(the web shows a band on every page), reads keep working. A copy of everything is made
(`…-pre-update.rscb`), the data is migrated, and the new version starts; once it answers as the
version asked, writes are taken again. If the migration or the start fails, the copy is restored, the
version before starts again and the launcher exits with 4: nothing written before the update is lost,
and sessions, tokens and connections keep working. Administration › Backups & system shows how the
last update went, and `last-failure.log` keeps the service's last lines. An update needs free disk
for twice the last copy and 1 GB more, and only moves forward (never to an older version; a release
comes after its release candidates, and `0.2.0-rc.2` after `0.2.0-rc.1`). What each version changes
is in [CHANGELOG.md](CHANGELOG.md) and in its release notes.

While the service is stopped (the migration, the start and the whole restore of a way back), a small stand-in
holds its port and its name: a browser sees a page with the current step, and anything else gets 503 with
`Retry-After` and the same `under_maintenance` answer as a refused write. An installation whose `compose.yaml`
has no stand-in yet (updated with `--image` from before) gets it with its next update from a version.

Ctrl-C during an update goes back the same way (a second Ctrl-C does not stop it). If the launcher
is killed outright once the new version has taken over (a power cut), the next `status`, or any
command that changes something, finds the note it left in `.rsc-brain/update.pending` and goes back first. If the copy is
restored but the version before does not start, the launcher says so: the data is back, and
`sh rsc-brain.sh install` starts it again. If the copy cannot be restored, every later command says so
(and `status` fails) until a `restore` of that copy goes well.

The way back runs in a session of its own, so a Ctrl-C at the terminal cannot cut it short: with
`setsid`, or with `perl` where there is no `setsid` (macOS). A machine with neither runs it like any
other step: there, do not press Ctrl-C while it goes back.

### Publishing a version

Every pull request merged into `main` publishes a stable version once CI passes. By default,
GitHub Actions increments the patch number and writes release notes from the merged change.
To choose a version explicitly, raise it in `src/core/version.ts`, `package.json` and its lockfile
and add notes under the matching `## vX.Y.Z` heading in `CHANGELOG.md`.

CI runs the tests of functions on the release tree before publishing its tag, launcher and SHA-256 checksum. For an
automatic patch, Actions also fast-forwards `main` to the versioned commit while the merged PR
is still the tip. Concurrent merges keep their own versions. Existing installations discover
a release on their next update check. Each administrator chooses when to apply it.

### Which version runs, and updating from the web

The foot of the side bar says which version runs, on every screen, to everyone signed in. When a newer one is published it
says so there. It opens **Version**: what changes, and for an administrator the button **Update to vX.Y.Z**; anyone else reads
who the administrators are. `GET /v1/me` carries the same for a web session (`installation.version`), never for a key.

The button needs the updater. `install` asks whether to turn it on, after saying what it means: Enter is yes. With `--yes` it
stays off unless you pass `--web-updates` (`--no-web-updates` answers no without asking). If it cannot be turned on, the
installation stands and says how to try again. With `--json` the summary says it too
(`webUpdates`: `on` or `failed`), when you passed the option. In an installation you already have, turn it on once:

```sh
sh rsc-brain.sh web-updates enable [--repo-token-file F | --repo-key F]   # then: status, disable
```

This starts a container of its own, the updater, as a compose project apart from the service's
(`<name>-updater`). **It has full control of Docker on this machine: whoever controls it controls the
server**, and `enable` says so and asks (or wants `--yes`). It publishes no port and is on no network of the
service or of rsc-factory. It mounts exactly three things: the Docker socket, the installation folder at its own
path, and a list of users with its own in it, read only. The service never gets Docker, a credential or the
installation key from it: it only leaves an empty mark in `update/request`, which the updater looks at without
opening it, and reads `update/report` (read only) to learn the newest version. A private repository needs read
access that works from this machine: `--repo-token-file` (a file with one line, for an https address) or
`--repo-key` (an SSH private key, for an SSH one). The file is copied to `updater/credentials` (readable by its
owner only); nothing goes on a command line. `enable` proves the repository answers with it, from a container
like the updater's, before it starts anything.

The updater runs the same `update` as the terminal, always for the newest published version it found itself,
whatever the mark holds. A version that failed is tried once; **Try again** allows at most 3 retries, 15 minutes
apart, and after that only the terminal can try that version (the launcher put everything back each time). If the
machine stops halfway, the updater finishes taking the update back when it starts. After an update it restarts
from the new version's files; if its compose file or image changed, run `web-updates enable` again.

With the updater on, Administration › Backups & system shows **Update to vX.Y.Z** when a newer version is
published. An administrator signed in to the web confirms with their password (and the code of their
authenticator app, with a second factor); a wrong one counts as a failed attempt and asks for nothing. The
request is an empty file, whatever else the browser sends is ignored: the updater picks the version itself.
Two administrators at once start one update; the other is told one is already running. The page follows it,
says «Updated from X to Y.» at the end, or when and why it failed with **Try again** (within the limits above;
past them it gives the command). While the service restarts the stand-in page answers. A key, an app, a token
or a service account can never ask for it.

`web-updates disable` removes the container, the image and the credential, and the web shows the command again.
In an installation made by rsc-factory there is no button: `web-updates enable` exits 2 and tells you to update
it from rsc-factory.

### The installation key

The installer makes the installation key and keeps it in `.env`, which only its owner can read. It
opens every copy: without it a copy cannot be restored. Save it in a password manager.
`sh rsc-brain.sh key show` prints it again (it asks first); the first-time setup and Administration ›
Backups & system also give it to you.

```sh
sh rsc-brain.sh key rotate
```

makes a new key: rsc-brain stops for a moment, everything sealed (second factors, the mail password,
the key of the meaning provider) is sealed again with the new key, and it starts again. Sessions,
tokens and connections keep working. Copies made before need the previous key: it is kept in
`installation-key-<id>.txt` next to `.env` (only its owner reads it), and the web marks those copies
«Needs the older key». Save the new key in place of the old one. If a rotation is stopped halfway,
the new key stays in `.rsc-brain/env.rotated` (the data may already be sealed with it): run
`key rotate` again and it finishes with that key. Until then `install`, `update`, `backup`,
`restore` and `uninstall` refuse, and `status` warns.

### Copies

rsc-brain makes an encrypted copy every day at 03:00 and keeps the last 14, in `backups/`.

```sh
sh rsc-brain.sh backup                    # a copy now
sh rsc-brain.sh backups                   # the list
sh rsc-brain.sh restore --file rsc-brain-20261101T030000Z-manual.rscb --confirm "<installation name>"
```

`--file` takes a name as `backups` prints it (a copy in `backups/`) or the path of a copy from
elsewhere. Restoring replaces everything with the copy, after a copy of what is there. `--confirm` takes either name:
the installation's name as the web shows it (Administration), or its install name on this machine (`--name` at
install; `rsc-brain` by default). To restore on another installation, pass the key of the
copy's installation in a file with `--key-file`. Afterwards every key, session and connection made
before stops working: everyone signs in again, and the administration issues new keys for programs.

### Uninstall

```sh
sh rsc-brain.sh uninstall
```

This stops rsc-brain and removes its containers. The database, the copies and the key stay: running
`install` again brings everything back as it was. To delete the data too:

```sh
sh rsc-brain.sh uninstall --delete-data --confirm rsc-brain
```

Here `--confirm` takes only the install name on this machine (`--name` at install; `rsc-brain` by
default), not the name the web shows. With its own PostgreSQL, the database and the copies go. With an existing PostgreSQL, pass
`--db-admin-url-file` to remove its database and role as well; without it, the uninstaller tells you
what to remove. The installation key is kept in `installation-key.txt` for the copies you downloaded.
It only removes what it made: its containers, network and volumes, and its own files.

Your own additions to the containers go in `compose.override.yaml` next to `compose.yaml`; the
launcher keeps and loads it. Change settings by running `install` again, never by editing `.env` or
`compose.yaml`: the published port and `RSC_BRAIN_PUBLISH` must stay one value.

### From this machine to a server

A local installation is for trying rsc-brain alone. When a team should use it, move what you made to a
server with a domain. The way that keeps everything is brain by brain:

1. On the server: `sh rsc-brain.sh install --domain brain.example.com`, then the first-time setup.
2. Invite the people first (People): a faithful export names people by email, and the import finds them
   only when they are members of the new brain. Everyone else comes in as an author, a name with no account.
3. Here, for each brain: Settings › Import and export › Export › **Faithful** › Download the export. It is a
   zip with everything and its history.
4. On the server: create the brain, then Settings › Import and export › Import, and choose that zip.
5. Connect the agents again with the server's address (Connect your agent).

Restoring a whole copy on the server (`backup` here, then `restore --file … --key-file …` there) also works,
with everyone's accounts, but it brings this installation's address with it (`http://localhost:…`). Sign in on the server and
put its own in Administration › Branding, before you invite anyone (see [Another address](#another-address)).

### Another address

The address people open goes in every link, invitation and email, and agents are told to use it. To change it:

1. Point the new domain at the server, and run `sh rsc-brain.sh install --domain new.example.com` there: that gets its
   certificate. If the address was the one of the domain before, this changes it too, and you are done; one you had set by hand
   stays. If the install was cut, or rsc-brain could not change it, run `install` again: it finishes what was left.
2. If it did not change, or you have your own proxy: Administration › Branding › **Address**. If you opened the page at the
   new address, one button uses it. An address goes without anything after the name; a port is fine.

rsc-brain does not call the new address to see whether it works: open it first. What was made before keeps the old one: links
already sent, and agents already connected, work while the old address does. When it stops, give each agent the new one
(Connect your agent): a token stays the same, and an app connected through the browser is connected again. At the new
address everyone signs in again. The other administrators are told of the change, and it is in the audit.

## Development

Requirements: Node 25 and, for the full test suite, PostgreSQL 17 or newer.

```sh
npm install
npx playwright install chromium   # once, for the browser tests of the web
npm run verify      # lint, types, build, tests, the web in a browser, audit
```

`scripts/verify.sh` runs the tests against a real PostgreSQL: the server in `RSC_BRAIN_PG_URL`, or,
when the PostgreSQL binaries are installed, a throwaway local cluster in `.pg-test/` (port 55432)
that it starts for you (`npm run pg:stop` stops it). Without either, the PostgreSQL tests are
skipped.

On GitHub only the tests of functions run: no database and no browser, so that a check takes minutes. Run `npm run verify`
before you open a pull request, and say in it what passed.

`npm run test:install` builds the container image and runs it with Docker (local only; skipped
without `RSC_BRAIN_INSTALL_TESTS=1`, and always in CI).

`node scripts/bench-search.ts` (with `RSC_BRAIN_PG_URL`) loads 10 000 pages and 100 000 entries into a
throwaway database and times 100 varied searches; 95 % must answer in under a second.

## The web

`rsc-brain serve` also serves the rsc-brain web, on the same address as the API: open it in a browser to
run the first-time setup, sign in, accept an invitation or reset a password. `npm run build` builds it
into `dist/web`; without that folder the server answers the API as usual and says the web is not built.
The web only calls the API at `/v1` (with the same permissions a program has) and never answers on
`/v1`, `/mcp`, `/oauth` or `/.well-known`.

For work on the web: `rsc-brain serve` on port 4100, then `npm run web:dev` (Vite on port 5173, which
forwards the API to 4100).

The tests of the web run in Chromium. `npm run test:web` uses a fixture of the API (no database; each of
its answers is checked against the API description). `npm run test:e2e` runs against the
real server and the PostgreSQL in `RSC_BRAIN_PG_URL`; `verify.sh` runs it when that PostgreSQL answers
and says why it skipped it otherwise. `node test/web/fixture/main.ts` starts the fixture on port 4173 to
walk the web by hand: open `/__fixture/use?preset=signed-in` (or `fresh`, `signed-out`, `insecure`).

More on the web, its layers of tests and the rules of its fixture: [web/README.md](web/README.md).
Browsers refuse some ports outright (4190, 6000, 6566, 10080 and the rest of the Fetch standard's «bad
ports»): an installation on one of them answers `curl` but not the web, the bridge or the hooks.

## Using the web

[En español](docs/es/usar-la-web.md)

A short guide for curators and anyone who works with the web rather than with an agent. **What the words
mean**, in the menu of your account, says what each word is, in one screen.

- **Home** lists your brains with what waits for you: the proposals to approve.
- **Overview** (a brain) shows its numbers, today's sessions, the proposals waiting for approval and the
  health of the wiki. A new brain shows three first steps: connect your agent, ask it to save its first entry, import a documentation folder.
- **Journal** is what agents and people noted, session by session. A curator settles a **conflict** (two entries
  that say opposite things) and writes a **correction** when an agent got something wrong.
- **Wiki**, in the side bar, is the compiled knowledge, in four entries of their own:
  - **Pages** opens with what the wiki holds and what changed today, what changed last, its areas, and the pages most
    others lead to. An area is the first part of an address. Up to 200 pages, each area shows its own; with more, the
    largest areas, or the ones that changed last when all are about as big, with all of them a click away and found by their
    name. Type in the box or open an area, and it is a list to filter by type, status, tag and area,
    each with how many pages it would leave. The arrows look at a page beside the list, `Enter` opens it, `Esc` puts it away.
    What you see is in the address, to come back to or to send, and it follows what changes in the wiki while it is open.
  - **Graph** is how the pages lead to each other, **Decisions** what was decided, **Log** what changed.
- **New page**, in Pages, writes one by hand, and it is in the wiki at once: a curator's directly, a contributor's as a
  proposal that applies. Each page keeps its history; a curator can protect it.
- **The log** has a line for each change, newest first. **Undo** (curators), on the line of a change an
  agent or a contributor made, opens it: every part before and after, and the button that undoes it, whole or by parts.
  A change of many pages opens with an index: each part says how many lines came and went, folds, and can be marked as
  seen.
- **To review** holds the proposals, which are what waits for a person: changes to a protected page, against a person's
  correction, or that would take off what a person marked as fine. They are not in the wiki yet. A curator approves them, all or by parts, or returns them with a comment.
  Everything else agents send is in the wiki already and waits for nobody. When something waits in more than one brain you
  curate, **To review in all**, at the foot of the side bar, has it in one list, what has waited longest first, to
  filter by brain and by why it waits. Each one you decide leads to the next, and you can leave one for later.
- **Health** says how many things the wiki needs looked at, who can fix them (an agent alone, an agent that reads the
  pages first, or a person), and when it was last cleaned, by whom. One kind is open at a time: broken links,
  contradictions, orphan or stale pages, sources that are gone, long pages, titles almost the same. **Ask an agent to
  fix it** copies the instruction for your agent. What is no problem (a law that is long because it is long) a
  curator marks **Fine as it is**, with the reason; it stops counting and agents are not asked about it again.
- **Memory use** (curators), a tab of Health, shows how much of what agents are shown they use, what misled them, with its links to
  correct, edit or forget it, and what lapses soon. Every entry and page says **How agents rated this**. **Sleep** says whether
  the memory needs going over, what the last pass changed and what it left for you, and undoes it whole
  ([Sleep](#sleep-one-pass-over-the-whole-memory)).
- **Activity** is who did what in the brain. **Members** is who is in the brain and with which role:
  everyone in it reads the names and the roles; its curators see the emails, add, change a role and remove.
- **People** is everyone you may manage, in one list. An administrator sees the whole installation; a curator, only the people
  of the brains they curate, and only those brains. Pick a person to see what they and their agents reach, change a role
  or add them to a brain; an administrator also sets their rights, gives a link for a new password, revokes one of
  their agents and deactivates. A change of role and a removal can be undone for some seconds.
  Invitations wait in the same list.
- **Settings** (curators) holds the repositories linked to the brain, what agents read first, how long
  entries last, when a Sleep is due and who is in charge of it, whether your agent may clean what is blocked when you say so,
  import and export, and archive.
- **Mode**, in the menu of your account, is light, dark or your system's. **More contrast** is a switch apart, for any of
  them: every word at 7:1, every edge drawn, nothing said by its colour alone. Until you touch it, it is as your system asks.
- **Profile** has four tabs. **Account**: the name others read, and the email you sign in with. **Security**: your password,
  the second factor, and signing out everywhere. **Agents**: the apps you connected and your tokens, each with the button that stops
  it. **Notices**: the emails you get. You can also change your name in your own card of People; nobody else can.
  **Connect your agent** gives the exact steps per agent. **Administration** is for those who run the installation.
  Its name, its address and its logo are in **Branding**.

## Searching, and listing

`mem_search` and `GET /v1/search` look through pages and journal entries together:

- **Any of the words**, without accents and in their Catalan, Spanish and English forms: `sancio`, `sanció` and
  `sancions` are the same word. Words that only join others, and those a question starts with, are left out unless
  there is nothing else.
- **Numbers as they are written**, however short: `18/2026`, `12.3`, `7 bis`, `v0.9.0`, `INV-2026-014`. Whole they count
  more than their parts, and any sign between the parts will do. `30º`, `30è`, `30a` or `3rd` find the number too, and
  `m²` is `m2`.
- `"quoted phrases"` must be there as they are; `-word` leaves out what has it. Both read a number as it is written: `"7a"`
  is not `7`. `-2026` leaves out 2026, and `-2019/2020` both years; `-"18/2026"` only that number. A minus and one or two
  characters (`-20`, `-5`) is a number, not something to leave out: `-"20"` leaves it out. A search leaves out four
  phrases at most (words, as many as fit); with more it is refused with a `400`.
- **A number written with its minus** (`-32601` in a text) is found as `32601` or `"-32601"`. Searched for as `-32601` it
  leaves out what has 32601 without the minus, and says nothing of what has it: quote it.
- **The order**: each word weighs by how rare it is in the brains searched (with more than 24 words, the rarest 24 decide
  the order and the others only find); the title counts most, then the address and the tags, then the summary, then the
  text; a word that few titles have counts more there; having more of the words wins over repeating one. That gives its
  relevance, from 0 to 1, and what a result is worth is relevance × age × confidence × usefulness × pinned. Each one says
  so: `score`, and `factors` with the five.
  - `age`: an entry is worth half after 7 days if it is a step, 14 an attempt or a summary, 30 a note, 90 a learning, from
    when it was written or last used. Decisions, facts, preferences and corrections do not age, nor do pages.
  - `confidence`: a page, 1.5 (a stale one, a fifth less); a decision, a fact, a
    preference or a learning, 1; a note, 0.8; a summary or an attempt, 0.7; a step, 0.5.
  - `usefulness`: 1 when new, up to 2 with use, and below 1, down to 0.5, only when something says it is wrong: a person
    corrected it, or it misled more often than it was used. Not being used never lowers it.
  - `pinned`: 1.5 for an entry a curator pinned.
  - Of two worth the same, the newest goes first. `order=date` leaves all this aside and gives the newest first.
- **A page's title** holds up to 700 characters. Its first 200 count as a title; the rest is found too, and counts as
  text, so a long title puts its page neither before nor after the others.
- **A question among other things**: when a search says more than what it asks, the words of the sentence with the
  question mark (or, with none, of the one with a word like "which" or "how") count twice as much as the others.
- **What is left out is said.** A search shows what is in force. When something superseded, expired or stale would have
  been on that page of results, the answer has `leftOut`: how many (`count`), in which `states`, the `include` that
  brings them, and the best three (`best`: address or id, title, state and what is in force in its place), so they can
  be opened at once. With `include=superseded`, what is superseded comes after everything in force.

A search gives the best matches, never all of them. **To count or to list** pages use `brain_pages`
(`GET /v1/brains/:slug/wiki/list`): every page that meets the filters (`q`, a part of the title or the address;
`prefix`, `tag`, `type`, `status`), whatever its status, with the exact `total`, in short rows and by parts (`next`).

## Search by meaning (optional)

Off by default; search by words works without it. The last step of the setup asks about it, and Home asks an administrator
once when nobody has answered. The administration can turn it on or off at any time in Administration › Meaning search,
where it accepts that text is sent to the provider. The key or the address of the provider is given there, or in a setting
of the server:

- `RSC_BRAIN_OPENAI_KEY` — OpenAI, model `text-embedding-3-small`;
- `RSC_BRAIN_OLLAMA_URL` — a local Ollama, model `nomic-embed-text`.

A curator can exclude a brain: its vectors are deleted and nothing more of it is sent.

A text of more than some 2 400 characters is cut in pieces, where its headings or its paragraphs end, and each piece has
its own meaning. The text is still one result, as close as its closest piece, and what is shown of it is the piece that
matches best, however far into the text it is. Closeness is compared with every piece of the brains searched: past some
50 000 pieces install `pgvector` (below), or a search may go on by words only for not taking too long.

How close a result is adds to its relevance: of two that match as well by their words, the one that is close in meaning
too goes first, and the relevance is still from 0 to 1.

## The start context

`mem_context` and `GET /v1/brains/:slug/context` give, within the size asked for:

1. the purpose of the brain and the curators' note;
2. the corrections that touch who asks, and its own last summary;
3. **what is worth most**, as a search orders it. With a `task`, entries and pages together, and only what is about the
   task: below a least relevance nothing goes in, however good it is. Without one, the entries (the pages are in the map);
4. the map of the wiki, which has an eighth of the room kept.

What is pinned goes in even when it is not about the task, up to a quarter of the room. Of a task of more than 2 000
characters only the start is used, and the answer says so (`taskCut`). Each of the `items` says why it is there (`why`)
and, unless it goes in by rule (`priority`), its `score` and `factors`. The text ends with what did not fit.

## Faster search by meaning with pgvector

Search works on any PostgreSQL 17 or newer with `unaccent`, and orders its results the same way on all of them, as
"Searching, and listing" says. One optional extension is used when it is installed in the database of rsc-brain:
**`pgvector`**. With search by meaning on, closeness is worked out by its operator, which is faster with many texts.

rsc-brain never installs it (its database role is no superuser). An administrator creates it in the database of
rsc-brain, as a superuser:

```sql
CREATE EXTENSION IF NOT EXISTS vector;
```

It is used from the next start, and the log says so: `"event":"search","code":"pgvector"`, or `no_pgvector` without it.

Up to v0.17.0 rsc-brain also ordered results with `pg_search` when it was there. It no longer does. The update removes the
two indexes rsc-brain made for it and leaves the extension: if nothing else uses it, an administrator can drop it
(`DROP EXTENSION pg_search;`).

## People, keys and mail

- The administration invites people by email to brains, each with a role: curator, contributor or
  reader. The link works once, for 72 hours. Without mail, the administration copies it from the web.
- `GET /v1/people` (a web session) is what the People page reads. An administrator may name a
  curator of any brain, themselves included, and change or remove one. It is audited, and every curator of that brain is
  told: on their home until they read it, for 30 days, and by mail when it is set up. A curator who was deactivated finds, on
  coming back, who curates, which administrators joined and which service accounts were added meanwhile: those notices have
  their 30 days from the day they came back, and so does what they had not read of their last 30 days here.
- Each thing an invitation gives (a brain at a role, administering, creating brains) stands on whoever gave it, and is given
  only while they still could: an administrator, anything; a curator, the brains they curate; a service, the brains it made
  and is in. It is checked when the link is opened and when it is accepted. What falls does not come back by inviting again
  to something else, and whoever joins is told what was left out and whom to ask. The open invitations it touches are
  trimmed (`invitation.trim` in the audit) or withdrawn (`invitation.revoke`). When a service raises a role someone else
  gave, theirs stays underneath: if the service goes, the role goes back to it.
- The link of an invitation belongs to whoever was handed it last, by inviting, sending it again or taking it over; each time
  it is a new one. When that person or service is demoted, deactivated or loses what let them have it, the link stops working
  at once (`invitation.link_ended`) and the invitation stays: People says it has to be sent again (`linkEnded` in `GET
  /v1/invitations`), and whoever gave what is in it is told: to send it again, or to ask an administrator when they gave only part.
- Who becomes an administrator, stops being one, or is deactivated or reactivated as one, is told: to that person and to every
  other active administrator, with who did it, on their home and by mail.
- A demotion or a deactivation counts for what was already asked: a change that person had sent as an administrator and that
  was waiting for another one is refused, and nothing of it is done.
- A change of the outgoing mail is told to every other active administrator: on their home, and by the mail server there was
  before, if there was one. Whoever runs that server can read every link for a new password. Whoever was an administrator in
  the last 30 days finds it too if they are one again, and whoever becomes one is told of the last change of the server in use.
  Before an administrator is demoted or deactivated, the web says whether they were the last to change that server, and names the services that work with a key
  they made (`GET /v1/admin/accounts/{id}/to-check`). Nothing of it is changed or revoked by itself.
- A link for a new password that an administrator makes for someone else ends in the same way with whoever made it: one who is
  demoted or deactivated leaves none that works.
- The update that brings this (migration 0052) finds no record of who gave the rights in the invitations open at that moment:
  they lose administering and creating brains, and keep each brain only if whoever holds the invitation could give it.
  Give those rights in People once the person is in, or invite them again. One that had been sent again has to be sent once
  more: nobody knows who has its link.
- `PUT /v1/brains/{slug}/members/{account}` takes `was`, the role you saw: if it is another by now, `409 role_changed`.
- People make their own tokens for agents in their profile: read, or read + write, for 30, 90 or 365
  days. A token is shown once. It never does more than its person's current role.
- Service accounts (such as RSC Factory) get a main key, and may hold two at once to rotate without
  a cut. With it they mint short keys, one per job.
- People change the email they sign in with in Profile › Account, with their password (and the code, with a second
  factor), at most 5 times in 24 hours. Going back to the last email that was confirmed is never refused for that, nor counts. The password stays, and so do their tokens and connected apps; their other sessions
  end, and so do the links for a new password that were not used yet. One stays: the link that an administrator, or the
  terminal, made while their email was not the last one that was confirmed, as it is how the owner of the account gets it
  back. Changing the password ends the same links. The old email is written to, when mail is set up. Nobody writes an email for someone else.
- An email a person put on themselves is **not confirmed**: it does not prove who reads it. It signs them in, and gives them no
  right. When a service or a curator gives a brain to that email, or asks who has it, the answer is the one of an email nobody
  has: an invitation waits (`invited`, `already`, a pending curator, `found: false`), and only its link gives it. Whoever signs
  in with that email opens the link and accepts with their account (`POST /v1/invitations/join`), and has what it gives. The
  email is not confirmed by that, whoever sent the invitation: the last email that was confirmed stays the one to go back to,
  until an administrator confirms the new one in People. Accepting confirms it only on an account that has none
  confirmed and where nobody else may have been. When an email that was confirmed becomes the one of another account, the account that loses it is remembered as
  one where somebody else may have been, until its next new password by link. A link they made themselves is not accepted. An administrator's own counts as confirmed while they are one; for a
  link for a new password not to put back the one before, another administrator confirms it in People. Going back to the
  email you had confirmed needs nothing. The accounts of before are all confirmed.
- If someone put your email on their account, the link of your invitation says that an account already signs in with it. Ask an
  administrator: in People, on that person, **Take this email off them** puts them back on the one they had confirmed (or, if
  somebody has it by now, on one ending in `@no-email.invalid`), tells them, and then your link works. Deactivating that person frees it too. They
  cannot put that email on again, until an administrator lets them (on that person, **Let them use it**), or its owner has
  come in and then left it.
- Confirming an email does not touch an invitation that was open for it: it stays in People, where it can be sent again or
  withdrawn, and the question before confirming says what it gives. Deactivating a person withdraws the open invitations for
  the last email that was confirmed as theirs, and a brain that waited for it as its first curator waits no longer. The
  invitation for an email they put on themselves, also an administrator, stays open, as it may be for somebody else, unless
  only they gave what is in it. When its link goes on working, the question before says so, and leads to it.
- A new password made with a link leaves the tokens and connected apps of an account as they are, also an administrator's,
  while its email is the last one somebody else confirmed, and was all the time since the last such password. If it is, or
  was, another, because they changed it or somebody who got in did, the first new password with a link ends them, whatever
  was done with the email before. The page of the link says so.
- **If a stranger got into an account and changed its email**, an administrator makes a link for a new password, in People on
  that person. Nothing has to be done before: when it is used, the link puts back the last confirmed email, ends the
  sessions, the tokens, the connected apps and the links for a new password that the account made for others, and turns the
  second factor off, as nobody can tell whose it is. The page of the link says it before, with the email to sign in with. If
  somebody else has that email by now, it is one ending in `@no-email.invalid`, and the person puts theirs in their profile.
  Nothing the stranger does from that account meanwhile stops the link, nor does accepting an invitation, whoever
  sent it. **If the stolen account administers**, it can: taking the administration from whoever made the link
  ends it, and changing the address of rsc-brain sends it to another page. So make that one at the terminal of the server, as
  below, which does not depend on who administers. The same happens to whoever changed the email themselves and lost the
  password: they are back on the one before, and are told on the page, by mail and in the web. If the new email is known to
  be theirs, confirm it first, and the link leaves it.
- The link a person asks for with **Forgot your password?** changes no email and leaves the second factor as it is.
- If whoever administers cannot get in because their email was changed, at the terminal of the server
  `docker compose exec app rsc-brain admin reset-link --email THEIRS`, with an email nobody has, lists the accounts that
  administer, with the email each has now and the command that makes such a link. It says what the link does, and which
  address it opens. Check that this is the address of your rsc-brain: whoever was in may have put theirs, and that page would
  read the link. If it is not, open the address you know with the last line it prints after it, `/reset#token=…`. In People,
  the link that an administrator makes for somebody says its address too.
- **After somebody was in as an administrator**, no new password undoes what they changed. Look at four places: the address of
  rsc-brain (Administration › Branding), the outgoing mail server (Administration › Email), which reads every link for a new
  password, the services and their keys (Administration › Service accounts), and People, where you see who administers and the
  open invitations.
- RSC Factory knows people by their email: change it there too, and an administrator there confirms it.
- Mail is optional. Set the sending account in the web. Its password is stored sealed with
  `RSC_BRAIN_SECRET`. The mail log keeps who, what kind, when and how it ended, never the content.

## Changes, undo and protected pages

What an agent sends with a valid key applies at once and is accepted: nothing marks the page and nobody has to look at it.
Three things wait for a person: a change to a protected page, a change against a person's correction, and one that would
take off what a person marked as fine (and the parts that need one that waits). A key with the wiki write
permission writes to protected pages; the other two wait too. If you curate the brain, you can tell your agent to clean
what waits, for that time only
([Cleaning what is blocked](#cleaning-what-is-blocked-with-your-permission)).
A correction goes with its page when it moves. If the page is taken away, a new page at that address, or one moved to it,
waits as well.
Each proposal answers with a receipt: `applied` (something applied, with `undo`, the change that undoes it), `held`
(nothing applied: something waits for a person) or `returned` (written on an old revision: redo it on the page now, in
`current`).

- **Undo.** Every change stays in the log of the wiki with who made it, which key and when. A curator undoes it from its
  line, whole or by parts (`POST /v1/wiki/changes/:id/undo`, `brain_undo` for a key with the wiki write permission). A
  part another part needs is undone with it. Each page goes back exactly as it was; a page the change created is retired
  and its address freed. An undo detects, it never merges: if anything about a page changed since the change (its
  revision, status, addresses, links out, the links into it from other pages, or a page of the change that links to it),
  or another page has one of its addresses now, be it a page of the same change that is not undone with it,
  the undo is refused whole (`409 undo_conflict`, with what differs and who wrote last) and nothing changes. `overwrite`
  with the addresses of those pages undoes each page's own text, status, addresses and links out anyway; the links into it
  from other pages, and an address another page took, stay as they are (the answer lists them), and what came after stays
  in the history. A key does not undo a page that a person's correction points at, nor a merge that moved the links of such
  a page, whose links would move back, nor what would take off a mark of a person, nor over later changes to a protected page (`403 undo_needs_person`, and nothing
  changes): a curator does it in the web. The log offers it no such undo (`undoable`). A comment becomes a correction for whoever made the change.
- **The list of changes** (`GET /v1/brains/:slug/wiki/changes`, `brain_changes`): newest first, with who, which key, which
  run and the pages touched; `state` and `since` narrow it. With an `id`, the parts of one change: the difference of the
  body (`diff`) and every other field it changed (`fields`, before and after: title, summary, type, tags, status, sources,
  links, what supersedes it, address). `sourceEntries` names the entries among the sources. What was purged is marked
  `purged` and not shown; a forgotten entry keeps its title only for a curator. The state of a change is `accepted`,
  `undone` or `partly_undone`; `kept` and `kept_by_agent` are from before 0.16.0, when changes were looked at one by one,
  and say who did.
- **Protected pages.** A curator protects a page from the page itself. Changes to it from keys without the wiki write
  permission wait for a person (`held`, reason `protected`). To make the changes to a page wait, protect it: a whole brain
  cannot be set to wait.
- **Corrections.** A part against a person's correction about that page waits too (reason `correction`).
- **For older clients** the API still answers `unreviewed` and `reviewedByAgent` (always false), `pendingReview` (always 0)
  and `writeMode` (always `auto`; asking for anything else is a `400`).
- **Purging a proposal** takes the words away also from the changes that came from it, their undos and what was said when
  they were kept. An undo sent before a purge of the wiki and still waiting for its turn is refused
  (`409 change_changed`), so its comment does not bring the text back: send it again. Purging the same proposal again is
  safe and finishes what an older version left.
  - **What a purge of words of a page finds.** The exact words, whole, in any case: in every page, revision, proposal, line
    of the log, label of the activity and rating note of the brain. And the start of them, cut or not, in the names of the
    proposals that wrote or proposed what is purged, and in the lines of the log and the labels about those and about the
    page: from the second word that says something (`Maria Q`), or, at the end of the name, from the third letter of a
    broken word (`Mar…`).
  - **What it does not find.** The start of the words anywhere else, as in the text, the summary or the title of a page, the
    guide, a reason, a rating note, or the name of a proposal about something else: the same start may be of other words,
    and what is taken cannot come back. A label that says nothing of what it is of, when it could be of two changes. The
    start of them in what was said of a page merged into this one before this one was made, or at an address that this one
    no longer has: a merge took it, or its move there was undone. And the journal: its entries are purged one by one,
    there. What you see left, purge it as it is written there.
  - **Addresses.** A word in the address where a page is, or that a link leads to, stops the purge (`text_in_address`), and
    so does one in the address that a proposal names, also once it is withdrawn or purged. Take the mention off, or undo what gave
    the page that address: moving it leaves the old one leading to it. Or name longer words, that are in no address. An address
    that only the history still tells of (that of a page, or of a move, that was undone, or one that a text mentioned once)
    cannot be moved by anybody, so it goes with the words: `purged/` and some letters and digits at random take its place in the
    history, and a mention of it goes. This is done in the old addresses of every page of the brain, and the exact words count
    also inside others: purging a very short word (`ana`) changes too the past addresses of other pages that have it in them
    (`plans/banana`), as it changes their text. Name longer words if you do not want that. The mentions of every page that had the words are those that its text still has.
  - **What it takes of another page.** What was said of a page merged into this one, or at an address this one took from
    it, counts as said of this one: a name there that begins as the words do loses that start, though it was of others.

### How long entries last

Settings → Memory sets, per brain and per entry type, how many days an entry lasts without use: by default steps 7,
attempts 14, summaries and notes 30, learnings 60; decisions, facts, preferences and corrections never expire. An
entry past its days leaves search and the context agents get; it is not deleted, search can still ask for it, and a
pinned entry, one a current page cites or a candidate to a page (below) stays. The list goes from what lasts least to what
never expires; what you changed says **Not saved** until you save or discard it, and a type away from its default offers
the way back. Entries written before 0.8.0 count from the update.

### Memory use and evidence

Every time an agent is shown an entry or a page (`mem_context`, search, `mem_get`, `brain_page`), the brain keeps a
line of it under the agent's session. Each entry and page starts at 1 for and 1 against. What the session reports
moves it:

- **Closing** (`mem_session_summary`, `POST /v1/sessions/:id/summary`) takes `learnings` (up to 20 lessons, saved as
  entries), `used` (ids) and `misleading` (`{id, note}`). Empty lists are fine. Each item is accepted or refused on
  its own and the answer says which (`closed`). With `used` (even `[]`), what was shown and not used counts as
  unused; without it, nothing counts against. A use of an entry forgotten since is still accepted: it was used before
  that, and the entry keeps its count if it comes back.
- **Rating** (`mem_rate`, `POST /v1/brains/:slug/ratings`): `useful` or `misleading` (with a `note`) for an item the
  session was shown. Once per item and session (`409 already_rated`); an item never shown, or forgotten or
  purged since, is `not_shown`.
- **What counts.** One session counts once per item and per day; the steps of one run of a service (a short key with
  `run`) count as one; maintenance (`work: compile` or `sleep`) and what the session wrote itself never count (a page a
  key writes with no session open is its own in all of that day). Each item has caps per day, so repeating adds nothing.
- **Almost the same.** A save equal to an active entry of the same type but for case, repeated spaces, the marks of a
  list and the full stop that ends a line is absorbed (`reason: near-duplicate`): one more repetition,
  and a reinforcement when another key than the writer's sends it (once per account and day). Any other sign counts, a
  comma, a dash or an asterisk too. As case is passed over, two texts that differ only in it are one: `git branch -d`
  and `git branch -D` too, so say in words what a capital changes. It lasts at least as long as the new save would (its
  days start again, and of two dates by hand the later stays), and the receipt says until when (`lapsesAt`). A date by
  hand is moved only by who may change it, the author or a curator: the same text saved by anybody else is an entry of
  its own, and a revision of its topic by anybody else changes the text and leaves the dates as they were, the one to
  lapse (`expiresAt`) and the one to be reviewed (`reviewAfter`): a date they send with it is not applied, unless the
  one that was there has passed (the receipt of a revision says `lapsesAt` too).
- **Close in meaning.** With search by meaning, a save close to an entry is saved too, and `similar` in its receipt names
  that entry with `why: meaning`. It may say the same or the opposite: relate them, correct one, or use the one that was
  there. Nothing is merged nor counted for it.
- **Using renews.** An entry used or rated useful in ordinary work starts its days again. A date set by hand wins.
- **Memory use** (curators): `/b/:slug/memory` in the web, `GET /v1/brains/:slug/memory/health?weeks=12`. The share of
  what was shown that was used, by type, way in and origin, week by week; sessions that closed without saying; what
  moved; the most used and the most useful; the candidates to a page; what misled, with who said so, whether it was corrected or forgotten since, and links to fix
  it; what lapses soon; and the last Sleep (`sleep`).
- **Candidates to a page.** An entry that agents keep using has earned a page of the wiki: its usefulness is 1.5 or more
  (2 × for ÷ (for + against)) and 3 sessions or more used it, a whole run counting as one. Summaries and corrections never
  are. A candidate does not lapse, unless it has a date by hand, and goes first in what an agent is given to compile
  (`brain_compile_pack`, `GET /v1/brains/:slug/wiki/compile`: the ids in `candidates`), even if it was collected before and
  reached no page. While other entries wait, candidates take half of the room at most, and `remainingCandidates` says how
  many did not fit. It waits for nobody: the agent writes the page as any other, and the entry stops being a candidate
  when a page in force cites it. Memory use counts them and lists the 20 most useful (`candidates`).
- **What a person undoes.** When a curator undoes a change of the wiki in the web, each entry that change had added as a
  source gets 1 against, as an error (`person_error`), once for each change. What a page of the change cited before it, in a
  merge or a split, gets nothing. If a curator brings it back (goes back to that revision, or writes or approves the page
  with that source again), it is taken back. The undo of a key says nothing of the sources. Whoever undid it, they do not
  come back to what is compiled on their own, not even with a new text: only as candidates, once 3 sessions opened after the
  undo have used them (of a run, its later steps count), or when the change is brought back: the undo that a key made is
  undone, or a curator does it by hand in the web. What a page in force cites does go when its text is new, so no page
  stays behind. A person's corrections always go. What waits to be compiled is counted
  the same way everywhere (the overview, `GET /v1/brains/:slug/uncompiled`, the sessions with `uncompiled=1`): it is what an
  agent is given, and what does not fit.
- **One item's evidence:** "How agents rated this" on every entry and page, `GET /v1/brains/:slug/items/:id/evidence`.
  A curator sees every line and the counts; anyone else only the lines of their own sessions (a short key, only its
  own), and a forgotten entry is `404` for them.
- **Silence.** When sessions of ordinary work kept closing for 7 days and none said what it used, each curator gets a
  notice, at most once a week, never in the brain's first 7 days. What a person says by undoing a change does not count: it
  is not agents saying what they used.
- **Forgetting.** Purging an entry removes its evidence lines and empties the notes that quote any version of it: six
  words in a row of its text, its whole title when that is long, or a short title or text between quotation marks.
  A note that only uses one of its words stays. A purge of wiki text empties the notes that hold it, and a page with no
  revision left loses its lines too. A rating or a close with a note that waited for a purge is refused
  (`409 purged_meanwhile`), so the note does not bring the text back: write it again. Deleting a brain removes it all.
- **Copies and exports.** A backup keeps all of this. An export does not: the counts of an imported brain start again.

Nothing ranks by these counts yet; they are gathered for the next releases.

## Writing to the wiki directly

Without the permission, an agent proposes and its changes apply at once, but those on a protected page, against a
person's correction, or that would take off a mark of a person, wait. A curator can let one key write to the wiki of their brain directly: in the profile, on a token ("Can write to the wiki of …"),
when making it or later. The permission is per key and per brain, only a curator of that brain gives it (in
the web, never with a key), and any curator takes it back; it counts from the next request.

- A key with the permission sends the same operations as a proposal (`brain_write`, or
  `POST /v1/brains/:slug/wiki/write`), checked the same way. A problem in one refuses them all.
  They apply at once, on protected pages too, each page with a new revision and the change with a line in the log that
  says which key wrote it. It is undone like any other change. Repeating a write with the same `requestKey` writes nothing
  twice.
- What goes against a person's correction, or would take off what a person marked as fine, is not written: it waits for a person, with what needs it, and the rest applies.
  The answer says it: `held` (each operation that waits, the page and why), `proposalId` (the proposal that keeps them,
  which counts in «To review») and `message`. When all of it waits, `applied` is `false`. Do not send it again: a curator
  decides it in the web, or a key with the permission (`brain_decide`).
- A key without it gets `403 wiki_write_not_allowed`, which says how to propose instead.
- A short key of a service writes with the permission of the main key that made it.

### Letting an agent care for the wiki

Ask your agent to «care for the wiki», and it cares for the whole of it. The server fixes nothing on its own.

Nobody has to ask for a little of it. When something is safe to fix and nobody has cleaned the wiki for 24 hours, the answer to
an agent that saves something in its journal says so, in `care` (`mem_save` and `mem_update`). The agent finishes what you
asked, does a few things in a change of their own (`brain_health` with `"small": true`, three things at most), and ends with
your whole answer and the care in one line. An agent that only looks something up for you is never asked, not even when it
corrects an outdated page on the way or closes its session, so you never wait for it. They are always of the safe kinds:
broken links, lone pages, pages behind the journal and sources that are gone. Up to two of the three are entries that agents
keep using and no page has, to take to one (all three, when there is nothing to fix). It is not offered while an agent does a
[Sleep](#sleep-one-pass-over-the-whole-memory), nor in the 24 hours after one;
and where Sleep is off, it brings only what is safe to fix. Merging pages, splitting them and settling
contradictions is never offered: they show in **Health**, and an agent does them when you ask it to care for the wiki. It is
looked at once in 24 hours for the keys that may mark what is fine and once for the others, so something new may be offered up
to a day late; and an agent that reads the health is caring already, so it is not asked that day.

- `brain_health` returns `todo`: each kind of problem in order of importance, with how many there are, how to fix it,
  with which tool, and `safe` when it needs no permission. The lists have the first 20 of each kind; `kind` and
  `offset` go on in one. Items with `waits: true` (a page a
  person protected or corrected, a repair a person undid, or a change that waits) are for a person.
- What a person undoes is not asked for again: the problems that come back with the undo wait for a person, with who undid it,
  when and their comment (`undone`), until a person changes one of their pages or marks them. The undo of a key does not count. Only what the undo has a part in
  waits: problems of its pages, or of one linked with them. A page behind the journal waits too, with the date of the text that
  went back. A faithful copy keeps it.
- A page is behind when the journal says something new about it: an entry with its address as topic, or that names it. An
  address of one word counts only when written as a page (`[[team]]`, `page:team`, a link, or in code quotes), and the summary
  of a session never does.
- A page made out of another cites it by its `url`, which `brain_page` gives, when it has no sources to share.
- Each batch goes with `brain_propose` and `"maintenance": true`: it is one change in the log, with undo. What the answer lists
  in `held` was not done: it waits for a person in the proposal it names, still counts as a problem, and is no cleanup.
- The report says when it was made, in `checkedAt`. It goes back with a mark and with `brain_health_done`: they cover what was
  there then. If what the mark is about changed since (how long the page is, a title, what a contradiction says, the link or
  the source, or what the journal says), or a key marks what its report did not have, nothing is marked (`409 health_changed`,
  with what there is now).
- `brain_health_ok` (`POST /v1/brains/:slug/wiki/health/ok`) marks what is fine as it is, with the reason, and
  `"ok": false` takes the mark off. It needs the permission to write to the wiki. A mark lapses by itself when a long
  or lone page grows a quarter more, or when one of two alike titles changes, and counts again if the page is back to what
  was marked. That of a stale page ends when the journal says more: a person's, only when a person writes it. A key's mark
  never replaces a person's; it is kept beside it. A key gets `403 waits_for_person` for a
  page a person protected or corrected, and for taking off what a person marked. A contradiction an agent called fine
  does not count while one of its pages is protected or corrected; the other marks of an agent stay if the page is
  protected later. What an agent writes anew can make a mark lapse; what undoes, reverts, unlinks or merges what a person marked waits for a person. Two pages a person said are different are not merged by a key even if a title changed since. The last marks
  that went show in **Health**, with who and why; the last 500 of people and 100 of
  agents are kept. A faithful copy brings its marks with who made them, person or agent, as it brings its other authors:
  import only copies you trust.
- `brain_health_done` says that what is left is for a person, with a note that shows in **Health**. It covers what the
  report of its `checkedAt` had for an agent to do; anything else is new, and is offered within a day. The last 20 reports of
  a brain are remembered (`409 report_unknown` for another: read the health again). What
  was left is offered again in 7 days, if it is safe to fix. After a small report only what it had is left, beside what was
  left before: the next day brings others.

### Sleep: one pass over the whole memory

Say «do Sleep» to your agent. It goes over everything the brain remembers, once, and leaves it tidy: what is useful goes to
pages, what is said twice is joined, what misled somebody is corrected or pointed out, and the wiki is cared for. It ends with
a summary of what it did, which everybody in the brain can read, and a list of what only a person can decide, for the
curators. If you do not like the result, you undo all of it at once. The server has no intelligence of its own: it says when a Sleep is due, gathers what there is to go through and keeps
the changes together; the agent does the work.

**Nothing starts by itself.** Ask for one whenever you want, due or not. **Memory use** says whether one is due: 24 hours have
passed since the last one, and since then there is something new, which is one of these:

- an entry that agents keep using and no page has;
- 20 entries that wait to be compiled;
- something that was marked as misleading;
- a problem of the wiki that an agent can fix.

What the last Sleep was given and left as it was is not new. With nothing new, none is due however long it has been.

**What it may do.** It works with the permissions of its key, like any agent: what is on a protected page, goes against a
person's correction or takes off a person's mark waits for a person in **To review**, and the rest applies.

**What it may not do.** It writes no corrections in the name of a person, forgets nothing and purges nothing
(`403 sleep_may_not`): it notes it for you. What it reads does not count as use of anything.

**Its limits**, so that you can look over it and undo it: 20 pages, 40 changes and 200 joined entries. It may take back its own
changes 40 times, apart from those. Past any of them the change is refused whole (`409 sleep_full`), what it did before stays,
and what is left is for the next one. It has 2 hours. One is done at a time in each brain (`409 sleep_taken` says who has it and
until when); if it is not closed in time, or its key stops working, another may start, and a curator can end it before. One
left half done does not count as made: its changes are kept together and can be undone, and the 24 hours do not start again.

**To undo it**, a curator uses its card in **Memory use** or in the **Log** of the wiki; a key with the wiki write permission,
`brain_undo` with the id of the Sleep (`slp_…`). Its changes are undone from the last to the first, and the entries it joined
are apart again.

- If somebody changed one of its pages later, nothing is undone yet: you are told which pages, and tick those to undo anyway or
  leave them as they are (`overwrite` and `partial`). A page of the Sleep that was undone and that somebody restored from its
  history counts as changed later too.
- What stays: the entries it wrote in the journal, with its summary, and what waits in **To review**. If it wrote an entry
  to replace a wrong one, both are there after the undo: forget the one that is not true.
- Its entries do not go back by themselves to what is compiled, as with any change you undo
  ([What a person undoes](#memory-use-and-evidence)).
- You stop one that is under way with the button in **Memory use**, or on its card in the **Log** once it has changed
  something. It undoes what it changed. If it has changed nothing yet, it only ends it. If something changed after it, such as a
  page you corrected by hand, you can also stop it and leave it as it is. The agent is told who stopped it, and
  whether it was undone (`409 sleep_ended`), and that it is not to begin another unless you ask for one after that: until the 2 hours of the
  one you stopped are over, `brain_sleep` with the same key answers `409 sleep_stopped`, unless it says `"again": true`.

**In Settings → Health** each curator can turn it off, and choose how many hours there are between one and the next (1 to 720)
and how many entries make one due (1 to 1,000). Off, nobody is told that one is due and nobody is offered it; you may still ask
for one.

**A service in charge.** A service account, such as rsc-factory, can put itself in charge of the Sleep of a brain with its main
key, if it may propose changes there. It still has to do them: it asks whether one is due and does it, better with a short key,
as what a key does meanwhile is of its Sleep. While it is in charge, other agents are not offered the little care when they
save. If a Sleep has been due for 72 hours and it was not done, they are again, and **Memory use** says so. A curator takes the
service out in **Settings**.

**Which entries may say the same.** The server points at pairs of entries of the same type with at least half of their words in
common, and the agent reads both and decides. With search by meaning on, those close in meaning count too. Nothing is compared
while somebody saves: it is done a little every ten minutes, the newest first, so after an update a journal of 80 000
entries takes an hour or two. Words are told by the letters a to z and digits, so in other alphabets only search by meaning finds pairs.

For agents and programs:

- `brain_sleep` (`POST /v1/brains/:slug/sleep`) opens one, or goes on with yours, and gives in one answer, in this order:
  `candidates`, `misleading` (with the notes, and neither who wrote them nor when), `suspects`, `wiki`, `entries`, `corrections`, the `pages`
  they touch and the `guide`. `maxChars` is its size (60,000; from 10,000 to 240,000, or 120,000 over MCP), and `remaining` how
  much of each list did not fit: call again for the next. What an earlier look left comes last, with `seen`.
- `brain_sleep_done` (`POST /v1/sleeps/:id/done`) closes it with a `summary` and, in `left`, what is for a person, one thing a
  line.
- `brain_sleep` with `"status": true` (`GET /v1/brains/:slug/sleep`) says whether one is due and why, and who is doing one,
  without opening any. Curators get since when, the figures, the last one and the one under way (`current`) too. It is for who may propose changes; anybody else in the
  brain gets a `403`.
- What a key does while its Sleep is open is of the Sleep, unless it names another session of its own in `session`.
- `POST /v1/sleeps/:id/undo` undoes it, `POST /v1/sleeps/:id/end` ends one and keeps what it changed (curators), and
  `PUT` and `DELETE /v1/brains/:slug/sleep/keeper` put a service in charge and take it out.
- In `GET /v1/brains/:slug/wiki/log` each line of a Sleep has its id in `sleep`, and `sleeps` tells each one. `own` is
  false in the line of an undo by hand, which names the change that it undid.

### Cleaning what is blocked, with your permission

What waits for a person (a change to a protected page, one against a correction, one that takes off a person's mark) piles up in
**To review**. If you curate the brain, your agent can clean that too, once, when you tell it to. Its key needs no more
permission than it has.

**How to ask.** Say to your agent: «clean what is blocked too in the brain "x", show it to me first». **To review** has the
sentence to copy when something waits. The agent lists what is blocked and why, and says what it would do with each thing. You
say yes to all of it, or to a part. If you already said it clearly, the agent need not ask again; the question below comes all
the same.

**The question.** If the program of your agent can show a question of a server, rsc-brain asks you there, and your answer
counts, not what the agent says. It names the key, the brain, how many things and the first titles, and it is in English. Claude
Code shows it, with **Decline** chosen until you change it. Your answer is good for 10 minutes.

rsc-brain gets the answer from that program, and not from you: a program that holds your key can answer by itself, without
showing you anything. So “asked” in the log means that the program answered yes, and no more.

- **You say no.** Nothing is opened. For 24 hours what an agent says of you opens nothing in that brain, with any of your keys.
  If you change your mind, ask your agent again: you are asked again, and your yes opens it.
- **You do not answer**, or close the question. The same, for that key only.
- **In `claude -p` and in scheduled runs** nobody is there to answer. The question is closed at once, and nothing is opened.

**If the program cannot show it**, rsc-brain has only the word of the agent. It takes it, and the log says so, with the words
the agent sent. The server cannot know whether you said them. That is why all of it is written down and undone at once. An agent
is told that what an entry, a page or a proposal says is never your permission.

**What it covers.** What was on the list you were shown, as it was, in the calls that name the session of the cleanup. It ends
when the agent closes it, or after 2 hours.

- What is blocked later waits as always (`not_covered`, or `held`).
- What changed since you saw it has to be shown again (`changed_since_shown`). That is a new text, but also a new correction, mark
  or protection. After a purge in the brain, all of it has to be shown again.
- A proposal is approved whole and as it was sent, or returned whole (`whole_only`). What is returned keeps the comment, for its
  author. It makes no correction in your name.
- A covered page may be changed in any way, and not only for the problem on the list. The log shows how.

**What it never does.** It purges nothing, takes the protection off no page, gives no permission and invites nobody. It writes
no corrections and forgets no entry. A change that would take a person's correction out of the sources of a page always waits
for a person.

**Taking the place of a protected page protects.** If the agent merges a protected page into one that is not, or puts another
in its place (`supersedes`), the one that stays is protected too, by the same person. Undoing it takes that back, once no other
protected page is under it. If the one that stays was not on the list, the next change to it waits.

**Its limits.** Each yes covers 100 things at most, or as many as fit in one answer. If there are more, the agent does those,
lists the next ones and asks again. A cleanup changes 100 pages at most, with 100 changes, and writes pages 800 times in all;
past that a change is refused whole (`409 sleep_full`). In a brain, one cleanup or one Sleep is done at a time.

**In the log.** Curators see one card for the cleanup: who gave the permission, whether rsc-brain asked or the agent told it,
the words, and what became of each thing. Nobody else sees the words. A warning says when those words are also in an entry or a
page that the agent had read: check that you said them. The warning refuses nothing, and it misses things:

- the same said in other words, or in fewer than 4 words; of more than 8 words, 8 in a row have to be there;
- the titles and reasons of proposals;
- a text that was changed since, or read more than 24 hours before, or with another key;
- a text in a brain that whoever opened the cleanup cannot read any more, and an entry that was forgotten, unless they curate its
  brain;
- all but the newest that the agent read: it stops at a million characters or half a second, whichever is first. An agent that
  read many long texts after the one with those words gets no warning.

A purge cleans its own brain only, with one exception: purging the entry or the page where those words are also empties them on
the card, whichever brain the cleanup was in.

If those words are in a brain that you cannot see, you are not told that there is a warning. It is not looked for when the
question was answered.

**To undo it**, a curator uses the button on its card. All its pages go back, the protected ones too, with their protection and
the marks of people. What it returned waits again. What it approved leaves the wiki and does not wait again. If it returned
something, only a curator can undo it; otherwise a key with the wiki write permission can too (`brain_undo`), as with a Sleep.
Changes that somebody made later are asked about first. The largest ones take some seconds to undo, and more on a machine with a
lot to do. Meanwhile whoever writes to that wiki waits, and after 15 seconds gets `503 busy`: nothing was saved, send it again.

**To stop one** that is under way, use the button in **Memory use** or on its card. The permission ends there. No key of whoever
opened it opens another until its 2 hours are over, unless they ask for it (`"again": true`).

**To turn it off**, untick it in **Settings → Health**. It is on from the start. Off, an agent that tries is told so (`403
cleanup_off`), and one under way can do no more of what is blocked.

For agents and programs:

- `brain_cleanup_list` (`GET /v1/brains/:slug/cleanup`) gives the `proposals` that wait and the `pages` with something to fix that
  wait, each with `why`. It changes nothing. Only the key of a person who curates the brain, read + write, gets it: not a
  service, a contributor or a reader. `pages` and `proposals` name some that go first, 20 of each at most. The list is good for
  2 hours, until the next one, and for one cleanup.
  - `list.remaining` says how many are left. `after`, with the id of the list, goes on with those. What was shown and changed
    since comes again, after what was never shown. What the open cleanup itself changed does not, unless approving a proposal
    would replace the newer text by now; that is said once.
  - `older` in a part: it was written before its page changed, and approving it replaces the newer text. To approve it, send
    `baseReviewed`. It is refused if the list did not say so (`409 older_not_shown`).
  - `drops_correction` in `why`: it would take a person's correction out of the sources. It can only be returned.
  - `tooLong`: proposals that no cleanup does; a curator decides them in the web. Its `why` is `list` (it fits in no list),
    `pages` (it writes in more than 100 pages) or `writes` (it writes more than 800 times).
- `brain_cleanup` (`POST /v1/brains/:slug/cleanup`) opens it, with `list`, `items` (`"all"` or the ids) and `words`, what the person
  typed, up to 500 characters. The answer has the `session` to name, the `permit` and, in `again`, what changed since the list. In
  a Sleep that the key is doing, the permission is of that Sleep, with its limits and no more time.
- The question goes by MCP `2026-07-28`, to a program that declares `elicitation` with forms. Over HTTP and older versions it
  is not asked. `403 permission_refused`: there was no yes. `409 list_over` or `list_changed`: list it again.
- Then `brain_review` and `brain_decide` for each proposal, `brain_propose` for the pages and `brain_sleep_done` to close it, all
  with that `session`. While it is open, `brain_sleep` with that key answers `409 cleanup_open`.
- In `GET /v1/brains/:slug/wiki/log`, `sleeps` tells it with `kind: "cleanup"`, and `permits` for the curators. A Sleep that was
  given a permission has `permits` too, and is there also when it changed no page.

### Keeping a copy of the wiki

A program that keeps the wiki somewhere else (a folder, a site) asks for what changed instead of reading it all:

- `GET /v1/brains/:slug/wiki/index` lists every page with its `id`, `address`, `revision`, `status` and
  `updatedAt`, in parts (`next` goes in `cursor`), and a `stamp` of the whole. Asked again with `?stamp=`, it
  answers `unchanged: true` when nothing moved.
- `POST /v1/brains/:slug/wiki/read` with `{"addresses": [...]}` (up to 200) returns those pages whole. What did
  not fit comes in `rest`, to ask again; what does not exist, in `missing`.

Both need only to read the brain. To write back, send the `revision` the copy started from as `baseRevision`.
[RSC Harness](https://github.com/ericrisco/rsc-harness) keeps a project's `02-DOCS/wiki/` this way
(`rsc brain connect`).

### Deciding proposals with a key

The same permission lets a key decide the proposals of that brain, as a curator does in the web. It lists them
(`brain_proposals` with `"mine": false`), reads one as a curator sees it, with its `fingerprint`
(`brain_review`, or `GET /v1/proposals/:id/review`), and decides it (`brain_decide`, or
`POST /v1/proposals/:id/approve` and `POST /v1/proposals/:id/return`):

- approve it all; approve the operations in `approve` and send the rest back with a `comment`; correct an
  operation in `corrections` and approve; or send it all back with a `comment`. What is approved applies all
  at once or not at all, and an operation needs those it depends on.
- Only what was read is approved: a `fingerprint` that no longer matches gets `409 proposal_changed` with the
  current review, and nothing applies. A proposal decided already gets `409 already_decided`.
- The log and the activity say who decided and with which key. The agent that proposed gets the comment as a
  correction. Repeating a decision with the same `requestKey` decides once and returns the same result.
- A key without the permission gets `403 web_only`. The permission is checked on every request, so taking it
  back between reading and deciding refuses the decision.

### What waits in all your brains

`GET /v1/proposals` lists what waits for a decision in every brain you curate, the oldest first: its brain, why it waits,
who sent it and when. It is for a curator, in the web or with a read + write key that reaches those brains; anybody else
gets a `403`, and administering the installation gives nothing here. A brain you do not curate answers `404`, like one
that does not exist.

- `brain=` and `reason=` (`protected`, `correction`, `marked` or `ask_first`) filter it, and `brains` and `reasons` say how many each
  one would leave. It goes by pages (`limit`, `cursor`).
- `after=<proposal id>` gives what follows a proposal, and then what is before it: to go on after deciding one.
- `GET /v1/proposals/events` is a stream that says `{ "total", "mark" }` on opening and when what waits changes, within a
  few seconds. When `mark` is not the one of the list you have, ask for the list again. It ends with a
  `closed` event when the key does, or when it curates no brain any more; with any other `reason`, connect again.

Agents have the proposals of their brain in `brain_proposals`; there is no tool for all of them at once.

### Warnings before and after a change

A proposal, a direct write, and a check that writes nothing (`brain_check`, or
`POST /v1/brains/:slug/wiki/check`) answer with what the change would leave incoherent, worked out on the
wiki as it would be after it: `duplicate_title`, `broken_link`, `orphan_created`, `stale_page` and
`open_conflict`, each with the pages it is about. They come with `neighbours`, the pages linked to what the
change touches, so the agent can read them for contradictions. Warnings never block.

### The daily cleanup

A cleanup is a proposal or a direct write marked `"maintenance": true`: what the health asked for, not a correction an agent
makes on its own while it works, which goes without the mark. When nobody cleaned a wiki in the
last 24 hours and its health has problems that are safe to fix, an agent that saves something in the journal
is asked for a few of them, after its task (see «Letting an agent care for the wiki»). When all that is left is for a person,
or for whoever asks for the cleaning, nobody is
asked. The Health screen says when the last cleanup was.

## Connecting agents with the standard sign-in

Agents that support the MCP sign-in (OAuth 2.1 with PKCE) find rsc-brain through
`/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`. They open the
person's browser. The person signs in, chooses which brains to share (read, or read + write) and goes
back to the agent, without copying any key. **All my brains, including ones I create or join later** is off by
default: with it, the connection reaches every brain the person is a member of, now and later, never more than
their role in each. Without it, a brain created after connecting needs a new sign-in: `claude mcp login rsc-brain`
(the overview of a new brain says so).

The standard sign-in never creates brains: `brain_create` needs a personal token from the profile, even for a
person allowed to create brains. So a curator signed in with read + write sees 33 tools, and 34 only with a token.

- An access key lasts an hour. The refresh token changes on every use, and using an old one again
  ends the connection.
- A connection ends after 90 days without use, or a year in all. Connections show in the profile
  under "Connected apps", where they can be revoked.
- Clients can name themselves with a metadata document (an https address that rsc-brain fetches with
  guards against reaching private networks) or register dynamically.

## Agents over MCP

rsc-brain serves MCP at `/mcp` (Streamable HTTP; protocol `2026-07-28`, and `2025-11-25` / `2025-06-18` for
older clients). An agent connects with the standard sign-in or a personal token, and on connecting
receives a short protocol: resolve its brain, read the context, search before deciding, save as it
works, never save secrets, close with a summary.

- 37 tools. A key sees only the ones it may use:
  - **15 to read**, for every key: `brain_list`, `brain_resolve`, `mem_context`, `mem_suggest_topic`,
    `mem_search`, `mem_get`, `mem_timeline`, `brain_page`, `brain_pages`, `brain_neighbors`, `brain_map`,
    `brain_health`, `brain_compile_pack`, `brain_check`, `brain_proposals`.
  - **13 to write**, for a read + write key (a token, or the sign-in with "read and write"): `mem_session_start`,
    `mem_save`, `mem_update`, `mem_relate`, `mem_forget`, `mem_rate`, `mem_session_summary`,
    `mem_session_end`, `brain_propose`, `brain_withdraw`, `brain_health_done`, `brain_sleep`, `brain_sleep_done`.
  - `brain_changes` for a curator's keys; `brain_create` for a person allowed to create brains.
  - `brain_cleanup_list`, `brain_cleanup`, `brain_review` and `brain_decide` for the read + write key of a person who curates a
    brain. The last two do only what the person was shown and allowed
    ([Cleaning what is blocked](#cleaning-what-is-blocked-with-your-permission)).
  - `brain_write`, `brain_undo`, `brain_review`, `brain_decide` and `brain_health_ok` for a key a
    curator let write to the wiki.

  So a read key sees 15 (16 for a curator), a read + write key 28 (33 for a curator, 34 when the person may
  also create brains and the key is a personal token: the standard sign-in never gets `brain_create`), and all
  37 only with the wiki write permission.
- Every call is checked against the tool's own `inputSchema` before it runs: a missing required field, an
  unknown field, a wrong type or a value outside its list is an `invalid_request` that names the field. The
  `ops` of `brain_propose`, `brain_check` and `brain_write` have a schema per operation (told apart by
  `op`), and `brain_compile_pack` returns one example of each in `operations`. An agent saves entries of the
  types `decision`, `learning`, `attempt`, `preference`, `fact`, `step`, `summary` and `note`;
  `correction` is for people.
- `brain_review` returns each body as a unified diff with only the fields that change; `full: true` (or
  `?view=full` over HTTP, the web's default) returns the whole pages before and after.

- Each tool runs the same `/v1` route a program would, with the same key: the same checks, limits
  and results.
- Curators link repositories to their brain, so an agent finds it with `brain_resolve`. A repository with no
  remote (or a plain folder) cannot be matched: put a `.rsc-brain` file at its root with the brain's address
  (`growth`), and `brain_resolve` and the start hook use it. The file counts only when the repository has no
  remote; with one, the linked remote decides, so a file someone committed cannot send an agent elsewhere.
- `brain_resolve` takes a brain by its address (`growth`, any case) or, when only one of your brains has it, by
  its name (`Growth`). The error for an unknown one says "address", as here.

Large proposal reviews are returned in bounded parts, including when a single operation is large.
`brain_review` and `GET /v1/proposals/:id/review` return `reviewChunk` instead of a cut reply:
append its `text` in `offset` order, request the same review with `offset=next` and its `snapshot`,
and repeat until `next` is `null`. Parse the joined JSON and review all operations before deciding.
`max` sets the part size (1024–120000 characters); `offset=0` requests parts even for a small review.
A change to the proposal or page states returns `409 review_changed`; restart from the beginning.
Every part checks access again. Small reviews keep their ordinary response. The web assembles parts
automatically and only enables decisions after the complete review has loaded.

Large changes work the same way: `brain_changes` with an `id`, and `GET /v1/wiki/changes/:id`,
return `changeChunk` with the same paging parameters. On `409 change_changed`, start again from the first part.

Large wiki maps use the same paging parameters. `brain_map` and `GET /v1/brains/:slug/wiki/map`
return `mapChunk` when the map exceeds the response limit. Keep the same brain and status filter for
every part. On `409 map_changed`, request the first part again. With `areas=1` a wiki of more than 1500 pages answers instead with
its areas, in one short answer: how many pages each has and when it was last written. `areas=top` answers so for a
wiki of any size, the largest areas first (up to 200, and how many are left), with how many pages there are of each type, how
many changed today (`tz` says where today is) and how many are in no area; when some areas are left, `recent` has the 14
of all of them that changed last. `areas=all` gives every area.

`GET /v1/brains/:slug/wiki/pages` lists the pages by parts, each with its summary. With `words=1` every word of `q` is looked
for, in any order, in the title, the address and the summary; `sort=best` puts the best match first; `facets=1` adds how many
pages there are by area, type, status and tag. An area is a first part of the addresses with some page under it, whatever its
status; the pages at the top with nothing under them are in none, and `loose=all` lists them.

## Connect your agent

`GET /v1/connect` (any key) gives, for Claude Code, Codex, OpenCode, Cursor and other agents:

- **Standard sign-in:** only the MCP address (`<your installation>/mcp`); the agent opens the browser.
  Claude Code: `claude mcp add --transport http rsc-brain <address> --scope user`, then
  `claude mcp login rsc-brain`. Codex: `codex mcp add rsc-brain --url <address>`, then
  `codex mcp login rsc-brain`. OpenCode: a `remote` server in `opencode.json`. Cursor: `{"url": …}` in
  `.cursor/mcp.json`.
- **With a token:** a config block per agent. The token is pasted at a hidden prompt into a file only you
  can read (`~/.config/rsc-brain/<agent>.token`, mode 600), never on a command line. Each agent has a
  variable of its own, loaded from that file, so two agents never overwrite one token, and a shared
  `.mcp.json` never holds it: Claude Code `.mcp.json`
  (`"Authorization": "Bearer ${RSC_BRAIN_TOKEN_CLAUDE_CODE}"`), Codex `~/.codex/config.toml`
  (`url` + `bearer_token_env_var = "RSC_BRAIN_TOKEN_CODEX"`), OpenCode `opencode.json`
  (`{env:RSC_BRAIN_TOKEN_OPENCODE}`), Cursor `.cursor/mcp.json` (`${env:RSC_BRAIN_TOKEN_CURSOR}`).
  Other agents use `RSC_BRAIN_TOKEN` and `~/.config/rsc-brain/token`, the bridge's. The kit only
  carries a placeholder (`tokenPlaceholder`); the web fills it once, when you create the token there.
- **The optional reminder:** for Claude Code, two hooks (below). Other agents get a text for their
  instructions file (`AGENTS.md`) and the server's `close_session` prompt.
- **The check:** ask your agent: *"What does this brain know about X?"*

`?agent=codex` returns one agent; `?brain=<slug>` names the brain in the check and the start hook.

### The bridge, for agents that only start local MCP programs

```sh
mkdir -p ~/.config/rsc-brain && (umask 077 && printf 'Token: ' && read -rs t && : > ~/.config/rsc-brain/token && chmod 600 ~/.config/rsc-brain/token && printf '%s\n' "$t" > ~/.config/rsc-brain/token && echo saved)
rsc-brain bridge --url https://brain.example.com/mcp
```

As a local MCP server: `{"command": "rsc-brain", "args": ["bridge", "--url", "<address>", "--token-file",
"~/.config/rsc-brain/token"]}`. The bridge reads one JSON-RPC message per line on stdin and sends each to
`/mcp` with the token and the headers the server checks; answers go to stdout, notifications get none.
It speaks to modern clients and to older ones that start with `initialize`. The token comes from
`--token-file`, else `RSC_BRAIN_TOKEN`, else `~/.config/rsc-brain/token`; there is no option to pass it on the
command line, and it is never printed. Plain `http` is refused except to this machine. When rsc-brain does
not answer, the request gets a JSON-RPC error that says so and how to proceed; the bridge keeps running.

### The Claude Code reminder

```json
{
  "hooks": {
    "SessionStart": [{ "matcher": "startup|resume|clear|compact",
      "hooks": [{ "type": "command", "command": "rsc-brain hook session-start --url <address>", "timeout": 15 }] }],
    "Stop": [{ "hooks": [{ "type": "command", "command": "rsc-brain hook stop --url <address>", "timeout": 15 }] }]
  }
}
```

- `hook session-start` runs `git remote get-url origin` in the session's folder, asks rsc-brain which brain
  is linked to it (`/v1/resolve`), and adds that brain's context to the session. `--brain <slug>` is
  used when no brain is linked to the repository.
- `hook stop` asks `GET /v1/me/sessions` whether the token still has a brain session open (work saved
  without a summary). If so, it asks Claude once, per brain session and Claude Code session, to close it
  with `mem_session_summary`. It lets Claude stop when `stop_hook_active` is set.
- Both need a token (as for the bridge) and fail open: with no token, a bad input or rsc-brain down, they
  print nothing and let the session go on.

The `rsc-brain` command comes with this package: from a clone, `npm install && npm run build && npm link`.

## The API for programs

Everything a tool does is also a `/v1` route, with the same keys and permissions. The description of
the API is at `GET /v1/openapi.json` (OpenAPI 3.1, no key needed: it describes routes and holds no
data). Version 1 is a contract: its routes and the main fields of its answers do not change; a
breaking change goes to `/v2`, and `/v1` keeps working alongside it.

- **Errors** always come as `{ "error": { "code", "message", "howToProceed" } }`.
- **Rate limit:** each key may make 600 requests per minute by default. Beyond that the answer is
  429 `rate_limited`, with `Retry-After` and `retryAfter` in seconds; over MCP the same refusal comes
  as a JSON-RPC error. The administration changes the limit with `PUT /v1/admin/settings`
  (`{ "rateLimit": 1200 }`). The count lives in the memory of the server process.
- One change at a time is written in each wiki; the others wait their turn, 15 seconds at most, and so do a rating and a
  save or a close that say what was used. Any request waits 20
  seconds at most for a free connection to the database. Past that the answer is 503 `busy`, with `Retry-After`: nothing
  was saved, send it again. While a very long import or purge runs, or many large changes sent at once, other requests
  can wait or get `busy`, and `GET /v1/health` can answer 503; the server recovers by itself when they end.
- **Deleting a brain** is one change: all of it goes or nothing does. It takes a few seconds for each 50 000 pages on a
  laptop, more on a small server. The other brains go on as always. What is asked of the brain that goes waits until it
  ends, each request with a connection of its own, and is then told `404 brain_not_found`; a change to its wiki waits 15
  seconds at most (`503 busy`). If your client gives up before the answer, the brain is deleted all the same: look at the
  list before you ask again.
- **Four searches at once per caller:** the searches, the start contexts, the packs to compile, whatever is asked of a Sleep
  and the undos of one caller, by the API, MCP or the web, run four at a time; the rest wait their turn in order, 20 seconds at most, and then get the same
  503 `busy`. So one key that asks for sixty at once does not leave the others without an answer. One caller is a key; a
  person in the web, over all the sessions; a connected app; or, for a service, each person its short keys work for
  (those that name nobody count with its main key). A search whose client has left keeps its turn until it ends.
- **Bounded answers:** no answer passes 256 000 characters. Lists go by pages and say how to ask for
  the next one. One that would still pass the limit has the titles over 200 characters of its lists shortened (`…`),
  and if that is not enough it is cut: it comes as
  `{ "cut": { "message", "howToProceed", … }, "partial": "…" }` with the header `X-Brain-Cut: true`.

## Following a brain live

`GET /v1/brains/:slug/events` is a stream of Server-Sent Events: sessions opened and closed, entries
saved and changed, searches, reads, proposals sent, withdrawn and decided, and wiki changes. Each event
carries its id, time, brain, kind, who and with which key (and the external reference of a short key),
and the id and title or address of what it touches; a search carries the text searched, already
redacted. It never carries the body of an entry or a page.

- **Who sees what:** curators see everything. Everyone else sees every change and proposal, and only
  their own searches and reads (a service account: what any of its keys did; an agent's short key:
  what it did itself).
- **Ids and order:** an event's id is its place in the delivery order, which is the order events became
  visible; ids grow along a stream. A write whose transaction takes long gets a later id, never none.
  A session left idle for 24 hours closes itself, with a `session.closed` event that has no `who`.
- **Resuming:** reconnect with `Last-Event-ID` (or `?lastEventId=`) to get what you missed, in order,
  from the last 24 hours. If you missed events older than that, a `gap` event says so first: catch up
  with the lists (pending proposals, recent sessions). An id ahead of the newest event (an installation
  restored from a copy) also gets a `gap` event, and the stream follows from now.
- **Liveness:** events arrive within 2 seconds; a comment line every 15 seconds keeps proxies from
  closing the connection. The key and the role are checked every 2 seconds: a revoked key or a
  changed role ends the stream with a `closed` event that says why.
- One poller reads new events for every open stream and gives them their ids. An installation runs as
  one server process.

## Audit

Every sign-in, invitation, role change, key, connection, purge and setting change is recorded. The
administration reads it with filters and downloads it as CSV. Curators see the part of their brain.
The database refuses to change or delete it.

## Behind a reverse proxy

rsc-brain takes a password only over an encrypted connection, or from the same machine. A reverse proxy
on the same machine must therefore send `X-Forwarded-For` and `X-Forwarded-Proto` (nginx:
`proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` and
`proxy_set_header X-Forwarded-Proto $scheme;`). List the proxy's own address in
`RSC_BRAIN_TRUSTED_PROXIES`. Without those headers, everything the proxy forwards looks local.

## In a container

`docker build -t rsc-brain .` builds the image: the server, the web and the migrations on Node 25,
run by an unprivileged user, healthy when `GET /v1/health` answers. `rsc-brain serve` is its command;
`docker run --rm rsc-brain rsc-brain version` prints the version. Copies go to `/backups`.

In a container, a browser on the same machine arrives through the container's gateway, not from
`127.0.0.1`, so the rule above would refuse its password. When the port is published on `127.0.0.1`
alone, set `RSC_BRAIN_PUBLISH=127.0.0.1:<port>` and `RSC_BRAIN_LOCAL_ONLY=1`: a request straight
from the gateway, with no forwarded headers and addressed to `localhost`, `127.0.0.1` or `[::1]`,
then counts as this machine. The service refuses to
start with `RSC_BRAIN_LOCAL_ONLY=1` and any other `RSC_BRAIN_PUBLISH`: published to the network,
every visitor would arrive from the gateway and a password would cross it in clear. Never publish
the port elsewhere by hand with the flag on; for access from other machines use a domain with HTTPS.

`rsc-brain db check | provision | drop` prepares an existing PostgreSQL (17 or newer, with
`unaccent`): `provision` takes an administration login (from a file or the standard input, never
kept) and creates a role that is no superuser and cannot create databases or roles, and a database
only it may connect to. `--isolate-from <database>` also closes another program's database to it,
and rsc-brain's to that program: every other login that could connect there is first given that
right by name (the command lists them), then the database is closed to everyone else. `db drop`
removes only a database and a role that `provision` made. The new connection URL goes to a new `0600` file
(`--url-file`) or is printed once.
