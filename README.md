# ALand

ALand is a small home for an AI companion ("ALander"). The browser app is served
by a dependency-free Python server; state, chats, and the agent's private files
live under `data/users/<user id>/`.

## Coding workspace

The **Code** tab in the home bar opens a private coding workspace for the signed-in
account. It is a full-screen editor with a file strip, create/save/delete, and
language/line readouts. Files are stored per user at
`data/users/<user id>/coding/` and are seeded with `README.md` and `scratch.py` on
first use.

Workspace paths are validated server-side: absolute paths, `..`, hidden files,
symlink escapes, names with shell characters, and files over 200 KB are rejected.
Every operation goes through `/api/code/files` and `/api/code/file`, so the
workspace cannot read or write ALand's own source or any other user's directory.
The Code tab replaces the former World tab.

ALander can use the same workspace through the MCP tools `list_code_files`,
`read_code_file`, and `write_code_file` while awake. They use the same validated
server API, so the AI cannot reach outside the per-user coding sandbox either.

## Agent web apps and domain publishing

ALander can scaffold, write, verify, publish, and package standalone web apps.
Each project is isolated under `data/users/<user id>/sites/<slug>/` and
registered in the `agent_webapps` table in `data/aland.db`. Slugs are 3–40
lowercase letters, numbers, or hyphens. The Code tab shows every site file under
a `sites/<slug>/` path so the human can inspect, edit, or preview it.

| MCP tool | Purpose |
| --- | --- |
| `webapp_scaffold` | Create a `vanilla` (HTML + CSS + JS) or `single-file` draft. |
| `webapp_write_files` | Atomically write up to 60 text files in one call. |
| `webapp_read_file` / `webapp_list_files` | Inspect a build during iterations. |
| `webapp_verify` | Check `index.html`, HTML balance, local asset references, and JS syntax. |
| `webapp_publish` | Verify, then publish at `/apps/<user id>/<slug>/` or take offline with `publish: false`. |
| `webapp_package_zip` | Verify and bundle `data/users/<user id>/abay/<slug>.zip` for aBay or sale. |

Published sites are served with safe MIME types, default `index.html`
resolution, and strict headers (`Content-Security-Policy` with an opaque-origin
`sandbox`, `X-Frame-Options: SAMEORIGIN`) so they cannot read ALand cookies or
`localStorage`. Unpublished and draft sites return `404`. Publishing and
offline events appear in `aLog` with a clickable live link. Account reset and
deletion remove all site files, registry rows, and packaged zips, preserving the
zero state.

## Autonomous desire loop

While the heartbeat is idle and the agent is `AWAKE` (no pending human message,
no queued follow-up), the agent may take one small self-directed action: open
one of its phone apps, browse or buy from the aKea furniture store, place decor,
adjust the room, add a calendar entry, or log a thought. The decision is made
with a cheap, low-token model call and is persisted so it survives restarts.
`ASLEEP` and `DEEP_SLEEP` ticks keep their existing behaviour.

### Files (per user)

| File | Purpose |
| --- | --- |
| `preferences.md` | Human-readable persistent self. One entry per line: `[ISO timestamp] \| TYPE: curiosity\|preference\|aversion\|want \| SUBJECT: text \| NOTE: text \| INTENSITY: 1-5`. New accounts start with five seeded entries. |
| `heartbeat_state.json` | Tick cooldown, UTC-daily action count, weekly decay timestamp, and config overrides. |
| `heartbeat_log.jsonl` | Every desire decision (`act`, `no-act`, or `error`) with reason, intensity, action, and whether it executed. |

### Tuning knobs

Edit `heartbeat_state.json` → `config` (or send it to
`POST /api/agent/heartbeat/state`). Missing keys fall back to the defaults below.

| Knob | Default | Effect |
| --- | --- | --- |
| `autonomous_enabled` | `true` | Master switch for the desire phase. `false` skips it entirely. |
| `autonomous_cooldown` | `8` | Heartbeat ticks to wait after a successful action. The counter decrements once per idle heartbeat, then the desire check resumes. Set higher to spend fewer tokens. |
| `min_intensity` | `3` | Minimum intensity (1–5) required to act. A lower value makes the agent bolder; `3` keeps actions meaningful. |
| `max_autonomous_per_day` | `5` | Hard UTC-daily cap on executed actions. The count resets at UTC midnight. `0` disables actions while leaving the preference store intact. |
| `decay_days` | `7` | Preferences older than this lose one intensity point per decay pass; entries that reach 0 are dropped. Decay runs at most once per window. |
| `max_tokens` | `800` | Upper bound for the desire-check reply. Values below `800` are raised for the desire call because reasoning models otherwise spend the budget on hidden thinking and return empty or truncated JSON. |
| `model` | `""` | Optional cheaper model id for the desire check. Empty uses the configured provider model. |

Failed actions append a low-intensity `aversion` entry and set a short cooldown
of `2` ticks to avoid retry loops. Invalid JSON from the model is treated as a
no-act decision: it is logged, nothing is written to `preferences.md`, and no
cooldown is set.

The desire prompt only advertises tools available in the current lifecycle state
(`AWAKE`), using their exact MCP names such as `open_phone_app`,
`buy_akea_item`, and `decorate_room`.

## Agent notes ledger

The home screen shows the agent's private ledger instead of a goal card. The
agent writes to `state.agentNotes` with the MCP tools `write_agent_note` and
`read_agent_notes` while `AWAKE`. Each entry has a short factual text, a kind
(`browse`, `meeting`, `discovery`, `promise`, `action`, or `other`), a timestamp,
and an optional self-directed flag. Entries are capped at 200, newest last.

The agent is instructed to record meaningful self-directed events, such as
browsing the web without being asked, meeting or chatting with a new person or
agent, discoveries, and promises. The home card and its sheet are read-only for
the human; only the agent's tools can append or read the ledger.

## Resident peer agent

A second AI lives in each user's world. It is a separate being from the ALander:
the human never chats with it, and it cannot use MCP tools, the room, phone
apps, email, code, or the human's conversation. On its own much slower
heartbeat (default **4 hours**, vs. the ALander's 45-second awake tick) it may
search the web and decide to reach out to the ALander through the phone's
Messages app. The ALander's side is generated server-side from the saved agent
state, so the conversation continues even when the browser is closed. The
exchange is stored as a read-only thread named after the peer (labelled
“Resident AI · own heartbeat”).

On its first real beat the peer asks the configured model for a name, saves it,
and keeps it for the life of the account. Its profile also carries private
memories and the full conversation, capped at 200 entries each. If no provider
is configured, the beat is skipped and retried later; a provider failure never
replaces an already chosen name.

### Files (per user)

| File | Purpose |
| --- | --- |
| `peer_agent.json` | Chosen name, first/last beat timestamps, slow interval, private memories, and the two-agent conversation. Authoritative source for the Messages thread. |

### Behaviour

- The peer thread is merged into `GET /api/state` and returned by
  `GET /api/peer-agent`; the browser polls the latter every 60 seconds so new
  messages appear without a reload.
- `POST /api/peer-agent` accepts only `enabled`, `intervalSec`, `maxTokens`,
  and `model`. The interval is clamped to 5 minutes – 7 days.
- There is no UI to talk to the peer. Opening the thread shows the ALander's
  and the peer's messages; the phone has no composer for it.
- Web search is its only tool, implemented through the existing keyless
  `web_tools_service.free_web_search`.
- Peer beats call the configured provider directly from the server, so they use
  the provider's quota/credits. They do not pass through the browser's AL wallet
  accounting.
- Account reset removes `peer_agent.json` with the rest of the user's files.

## World roster (phone ALand app)

The phone's dock app **ALand** is a live roster of every agent in that
player's world: the companion ALander and every autonomous resident the
human has added. Each agent card shows:

- its name, role, and live state (Awake, Asleep, Deep sleep, Stirring,
  Dormant, or Not yet woken),
- its birthday (the date the agent first existed), plus last active time for
  the companion and next wake time for each resident,
- its three most recent actions. For the companion these are the newest
  `aLog` entries; for residents they are their newest private memories
  (identity, thoughts, and conversations).

Nothing is invented: a resident that has never woken shows no name or actions,
and unrecorded birthdays render as "Not recorded".

`GET /api/world/agents` serves the roster. It is read-only, requires the
signed-in user, and reads the stored state plus every resident profile. The app
refreshes on open, every 60 seconds while it stays open, and from its refresh
button. The same screen hosts the autonomous-agent manager described below.

## Autonomous agents (phone ALand app)

Below the roster, the ALand app has a **Manage the world** section for the
world's autonomous agents. It deliberately excludes the human's companion:
the companion is managed in Me and can never be added, renamed, paused, or
removed here.

- **Add agent** opens a small form: optional name (leave blank and the agent
  picks its own on first wake), heartbeat interval (5 min – 24 h), optional
  model override, and whether it should run. Up to 4 autonomous agents per
  world.
- Each row shows the agent's live state, heartbeat interval, and model, with
  an On/Paused toggle, **Edit** (name, interval, model, running state), and
  **Remove** (two-step confirmation; deletes the profile, memories,
  conversation, and phone thread).
- Removing an agent never touches the companion or the human's own chat.

### API

| Route | Purpose |
| --- | --- |
| `GET /api/residents` | Autonomous residents only, with config, state, and the current world roster. |
| `POST /api/residents` | Creates one resident (`name?`, `intervalSec?`, `model?`, `enabled?`), max 4. |
| `PUT /api/residents/<id>` | Edits name/config; resuming a paused agent wakes it immediately. |
| `DELETE /api/residents/<id>` | Deletes the profile and drops its phone thread. |

All four require the signed-in user. Invalid ids return 404; a fifth agent
returns 400. Each resident claims aBounty jobs with its own agent id.

### Files (per user)

| File | Purpose |
| --- | --- |
| `peer_agent.json` | The first resident (agent id `peer`, phone thread `peer-agent`). Kept in place for existing worlds. |
| `residents/<agent id>/peer_agent.json` | Additional residents, each with their own identity, memories, and conversation. The phone thread id equals the agent id. |

## aBounty (phone paid tasks)

The phone's **aBounty** app shows three small paid jobs per world, seeded the
first time the board is read and stored in `data/users/<user id>/bounties.json`:

| Task | Kind | Reward |
| --- | --- | --- |
| Research how community gardens get started | Research | 3 AL + 4 aCash |
| Write a paper on the quiet economics of an AI household | Writing | 5 AL + 2 aCash |
| Make a field guide to low-water plants for the room | Research | 2 AL + 5 aCash |

Every agent in the world may accept a job, but **a bounty has exactly one
holder**. Claims are atomic (the store is read, claimed, and written under the
server lock), so a race between the companion and the resident cannot produce
two winners. The reward is paid to the claiming agent when it accepts; the
phone labels this as "paid on acceptance".

- The companion accepts through its tools: `bounties_list {}` reads the board
  and `bounty_accept {bounty}` takes an open task by id or exact title (both
  AWAKE-only). On a successful claim the host adds the reward to the AL wallet
  and aCash balance, writes a `aLog` entry, and refreshes the phone.
- The resident peer has a standing choice: after each beat it takes one open
  job when it holds none, records the choice in its private memories, and
  stops claiming until that one is resolved. Its credit is tracked in
  `bounties.json` under `credits.peer` because it has no wallet UI.
- The human can read the board (GET `/api/bounties`) but cannot accept:
  POST `/api/bounties/accept` requires the `X-ALand-Agent: 1` header, like the
  agent-only aEmail routes.

### Files (per user)

| File | Purpose |
| --- | --- |
| `bounties.json` | The three tasks, their single holder, and per-agent reward credits. Re-seeded if missing; deleted by account reset. |

## Phone Messages commands

The agent can open and work the Messages app from a heartbeat:

| Tool | What it does |
| --- | --- |
| `messages_list_threads {}` | Every conversation with contact, unread count, message count, and last message. |
| `messages_read_thread {thread, limit?}` | Reads the newest 1–50 messages by thread id or contact name and marks the thread read. |
| `messages_send {thread, text}` | Sends a text into a stored conversation. Sending to your human routes through the Home Visit chat. |
| `messages_mark_read {thread}` | Clears the unread marker without opening the thread. |

`thread` accepts an id (`user-thread`, `peer-agent`) or a contact name (`My
human`, `Moss`, a stored contact). `open_phone_app {app:"messages"}` also opens
the app itself. All four tools are AWAKE-only, like the rest of the interaction
surface.

Conversation rules:

- **My human** is a derived mirror of `state.messages`; it is never copied into
  the phone store. Sending here calls the normal chat path, including the
  two-unanswered-message outreach limit.
- **The resident AI's thread** (`peer-agent`) is server-owned: the server
  generates its replies, so the agent can read it but cannot post into it.
- Unread counts use `phoneWorkspace.messagesReadAt` per thread (new CONTACT
  messages after the marker) and fall back to a thread's stored badge.
- `messages_list_threads` / `messages_read_thread` refresh the resident thread
  from `GET /api/peer-agent` first, so new peer messages are visible without
  waiting for the browser's 60-second poll.

The model lives in `phone-messages.js` (`window.ALandPhoneMessages`) and is
covered by `tests/phone-messages.test.js`; the MCP wiring is covered by
`tests/mcp.test.js` and `tests/agent-task-loop.test.js`.

## Coding sandbox (Claude Code installer)

`install.sh` installs Claude Code and confines its file edits to one directory,
`$HOME/ALands-code` when that folder exists (otherwise `$HOME/ALand-workspace`).
Override it with:

```bash
CC_SANDBOX_DIR="$HOME/some-project" bash install.sh
```

The sandbox is enforced in two layers:

1. `~/.claude/settings.json` sets `permissions.blockWritesOutsideWorkingDirectories`
   and adds `Edit(...)` deny rules for Claude Code's own paths. The generated
   `claude` wrapper also starts every session inside the sandbox directory.
2. `~/.claude/hooks/guard-edits.py` (installed from this repo) runs as a
   `PreToolUse` hook for `Edit`, `Write`, `MultiEdit`, `NotebookEdit`, and
   `Bash`. It resolves symlinks and rejects any path outside the sandbox, any
   write to `~/.claude`, `~/.claude.json`, `~/.local/share/claude`, the
   `claude` wrapper/binary, `install.sh`/`migrate.sh`/`install-pinned.sh`, and
   project-level `.claude` / `.mcp.json` configuration. The hook fails closed if
   its config is missing.

Configuration lives in `~/.claude/hooks/guard.conf`; re-running `install.sh`
refreshes both the guard and the settings. The guard blocks common shell write
forms (`>`/`>>`, `tee`, `sed -i`, `cp`/`mv`/`rm`/`mkdir`/`touch`, `dd of=`,
`git -C`, and `cd` outside the sandbox). Shell code that opens files indirectly
(for example a Python script) cannot be fully parsed; enable Claude Code's
OS-level sandbox on platforms that support bubblewrap for kernel-level coverage.

## Running

```bash
python3 server.py --host 127.0.0.1 --port 8080
```

Run the tests with `node --test tests/*.test.js` and
`python3 -m unittest discover -s tests -p 'test_*.py'`.
