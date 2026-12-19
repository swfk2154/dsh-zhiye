# Zhiye · dsh-zhiye

[中文](README.md) · **English**

A local memory plugin for DSH. It keeps facts, preferences and agreements worth remembering, so a new session, a new project, or another device (Web and phone on the same host) can pick up where you left off. Node built-ins only, zero third-party dependencies, no build step.

Current version: **2.1.0-rc.1 (pre-release, not packaged yet)**. Built for a trusted personal host: data is stored in plaintext on that host; there is no multi-user isolation and no encryption; nothing goes over the network except sync you start explicitly.

> **Status**: pre-release, mainly for personal use. Verified on a DSH `0.3.0-rc.1` host (Node 24.22.1): both the Web panel and the dsh-Go phone panel run for real (see the screenshots below). Long-running concurrency has not been stress-tested (see Known limitations).

Zhiye's prompt-injection stance: **by default the always-present context carries only a gist index of memories and a one-line hint, not the full memory text**. Details are fetched only when a cue matches or the model calls `zhiye read`. The one exception is `pinInject` (off by default): when enabled, pinned entries' full text is injected as a separate block every turn.

## Screenshots

### Web (DSH web / desktop)

There are two entry points: **Settings → 知页记忆**, or the "知页" conversation tab.

<p align="center">
  <img src="docs/screenshots/web-settings-en.jpg" width="100%" alt="Opening Settings → Zhiye memory inside DSH">
</p>

The panel reads top to bottom:

1. **Library and branch** — current library path, project switcher, and a branch marker.
2. **Four counters** — all / pending / confirmed / archived; click one to filter.
3. **Search** — across body text, fact keys, tags and source; track, verification state and time range live under "more filters".
4. **Capture and auto-recall** — the two collapsed switches bound to `capture` and `autoRecall`.
5. **Markdown import / export** — whole-library round trip for migration and backup.
6. **Entry list** — each row carries track, branch, verification state and timestamp, with the fact key above the body.

> The window chrome, sidebar and composer in the screenshot belong to DSH; only the dark panel on the right is Zhiye.

### dsh-Go phone app

The entry point is the "**知页记忆**" capsule on the plugin tab.

<p>
  <img src="docs/screenshots/mobile-plugin-menu-en.jpg" width="24%" alt="Plugin entry: library name and entry count (UI labels are Chinese)">
  <img src="docs/screenshots/mobile-panel-en.jpg" width="24%" alt="Memory panel: six entries and track counters">
  <img src="docs/screenshots/mobile-doctor-en.jpg" width="24%" alt="Doctor: ten read-only checks">
  <img src="docs/screenshots/mobile-semantic-model-en.jpg" width="24%" alt="Semantic model: ONNX and Ollama switch">
</p>

1. **Plugin entry** — the capsule opens with the library name and entry count (`DSH-Go · 417`), followed by the create, search, settings, refresh, journal, doctor and consolidate actions, then a track filter.
2. **Memory panel** — six entries on top (memories, journal, graph, consolidation, doctor, sync), then track counters, search, the capture / auto-recall switch and Markdown import/export.
3. **Doctor** — read-only checks that change nothing. The shot shows all ten green: total memories, pending, confirmed, archived, expired and unhandled, pinned, fact keys, keys with multiple values, suspected duplicates, long untouched, journal size, journal sessions, journal messages, lock state, disabled automations, and version — each with a concrete number.
4. **Semantic model** — switch the semantic backend between local ONNX and Ollama; the model is verified before switching, and a failed check keeps the previous setting.

> The library path and entry count shown on the phone come from the phone's own engine. It is a separate library from the desktop one; nothing syncs automatically.

Screenshots come from a running panel holding the author's own project data; counts, paths and branch markers differ in your environment.

## Features

- **Memory store**: five tracks (project / daily / session / global / user), fact keys (one confirmed value per key per scope; conflicts need a human decision before the old value is replaced), tags, expiry, Git-branch scoping, pinning, the last 12 pre-change versions, and verification status (`verified` / `basis` / `checked`, which only a human can set).
- **Cue-based recall**: the prompt normally carries one gist line per memory (the resident index, at most 25 lines / 1200 characters). Details are pulled in only when the current message offers a cue (a port, a GPU, an agreement), together with the reason it matched; recalled memories record `hits` / `lastSeen` and get easier to surface over time. No cue, no recall — it does not guess. Full text is not injected by default; only `pinInject` (see Configuration) makes pinned entries' full text appear every turn.
- **Continuity**: at the start of a session, the previous session's summary and its last few turns are included.
- **Conversation journal**: user and assistant messages per project, searchable by keyword, with session summaries and an 8 MB per-file cap.
- **Association graph**: edges from shared fact keys, shared tags and text overlap.
- **Consolidation**: merges duplicates and flags stale entries — archive suggestions only, never deletions.
- **Doctor**: 10 read-only checks, each with concrete numbers.
- **Sync**: manually pull / push memories and journals with another host; the browser does not make a cross-origin request — the local server relays the https request. Merge-only, never deletes, off by default. No cloud sync and no real-time multi-device sync.
- **Model tool `zhiye`**: `search`, `read`, `propose`, `journal`, `doctor`, `skill`, `todo`. The model can propose, query, and record practices / todos; it cannot approve or delete memories.
- **Extension modules** (wired into the model tool and HTTP API, **no Web / phone UI**): governance (owner / admin / member / guest roles, explicit grants, HMAC-SHA256 hash-chain audit ledger), experience skills, intents/todos, prompt templates. Governance only records by default; `governance=true` enforces roles.


## Self-evolving memory (2.1)

- **Auto capture**: assistant sentences carrying conclusion/decision/rule/path/port/version signals are proposed as memories (max 2 per turn, 12 per session, skipping code blocks, questions and sensitive text; `autoDigest` defaults on).
- **Past conversation recall**: cues in the current message pull related fragments from the journal into a prompt block (excluding the current session); use `zhiye journal <keyword>` for full text.
- **Lessons**: `zhiye lesson learn` stores symptom/cause/fix/rule (project or global scope); lessons match by cues, accumulate uses, can be verified, and promoted into skills via `zhiye evolve promote`.
- **Self review**: every 6 real user turns a sticky due hint asks the model to check lessons and submit a reflection (`zhiye review complete`); failed tool calls and user corrections are captured automatically as review leads.
- **Self model**: the first turn injects a short summary of verified user/global facts, verified lessons, skills and the latest reflection.
- Mobile panel adds read-only **Lessons** and **Self review** entries; HTTP adds lesson/reflection/review/evolve actions. Data lives in `$DSH_HOME/zhiye/lessons.json` and `review.json`.

## Architecture

```
session events ──► capture.js ──► journal.js (conversation journal)
                           └─► store.js (auto proposals)
panel / tool / HTTP ──► store.js ──► disk.js (lock → validate → temp file → atomic replace)
every prompt ──► recall.js (gist index + cued recall + continuity) ──► system prompt
extension modules ──► skills.js / todo.js / prompts.js / governance.js (read/write when called by tool or HTTP)
```

- Library directory `$DSH_HOME/zhiye` (default `~/.dsh/zhiye`): `shared.json` holds the global and user tracks, `<sha256(cwd)>.json` holds a project's memories, `<sha256(cwd)>.journal.json` holds its journal; extension modules add `skills.json`, `todo.json`, `prompts.json` and `governance/`.
- Writes take a process lock (`.writing`) and land as "temp file + rename"; reads cache validated partitions by file identity.
- Retrieval is local lexical matching (Chinese/English words, adjacent Chinese characters, tags, fact keys, built-in synonyms). Local embeddings can supplement it.
- Every prompt gets only the gist index plus a one-line footer; the model fetches details with `zhiye read` instead of receiving the whole library.
- Module responsibilities, limits and prompt budgets: [docs/architecture.md](docs/architecture.md). Design rationale: [DESIGN.md](DESIGN.md).

## Install

Requirements: Node.js ≥ 20; the DSH range declared in `package.json` (`engines.dsh`); no `npm install` needed.

**Option 1: link the source directory** (on the host that runs DSH)

```sh
dsh plugin --profile web add /path/to/dsh-zhiye
```

**Option 2: install a release tarball into its own directory, then link it**

```sh
P="${DSH_HOME:-$HOME/.dsh}/dsh-go/plugins/zhiye-2.0.0-rc.2"
npm install --prefix "$P" --offline --ignore-scripts --no-audit --no-fund ./dsh-zhiye-2.0.0-rc.2.tgz
dsh plugin --profile web add "$P/node_modules/dsh-zhiye"
```

Pick one. Keep the source directory. Do not hand-edit Cordis configuration. Restart the engine as the host requires and refresh the page.

- There is no 2.0.0-rc.2 tarball yet: the repo ships source only, no `.tgz`. Run `npm pack` in this directory to build one.
- Uninstall: `dsh plugin --profile web remove dsh-zhiye`. Removes the plugin, not the library.
- Upgrading from 0.1.0 or 1.0.0-rc.x needs no data move; see [docs/migration.md](docs/migration.md).
- Maintainer notes on versions: DSH 0.2.x and 0.3.x are declared; 0.2.2-rc.5 has been run on a server; the 0.3 CLI needs Node 24.22.3+, and **0.3 has not been verified on real hardware**.

### Optional local semantic retrieval

The default embedding backend runs ONNX locally. Weights and the isolated Python environment live outside the plugin. Run `npm run models -- status`, then `npm run models -- install` if needed and `npm run models -- verify`. See [offline installation and licensing](docs/models.md).

## Web and dsh-Go

**Web** (DSH web UI)

- Conversation tab "知页": manages memories of the current project and session.
- Settings → 知页记忆: switch between projects that already have a library (the settings page has no conversation, so session-track memories cannot be managed there).
- Six sections in the panel: memories, journal, graph, consolidation, doctor, sync.
- Behind a reverse proxy a token is required: after a 403 the panel shows a token field.
- Extension modules (governance, skills, todos, prompt templates) have no Web UI and are reachable only through HTTP actions.

**dsh-Go phone app**

- Capsule "知页" above the composer; "收进知页" in the long-press menu of an assistant message; "暂存草稿" and "搜知页" in the plus menu; panel "知页记忆" (plugin tab in conversation details, or the chat panel).
- The panel has memories, journal (read-only), doctor and consolidation; **no graph, no sync, and no governance / skills / todos / prompt templates**.
- On older App versions without native forms, only executable actions are shown; create, edit, search and verify must be done on the Web.

> **The native phone panel appears only on the phone's own engine.** When the phone connects to a remote server, that host has no dsh-Go bridge, so no native panel appears (no capsule, no message menu, no plus tools, no panel); the only option is the App's "在网页版打开" (open in the Web UI), and model tool result cards still show. Native UI requires the dsh-Go bridge on the target host; the phone's own engine ships with it. The phone's engine and a remote server are different hosts with separate data; nothing syncs automatically.

## Configuration

Settings are stored per project (switch project in the conversation tab or the settings page). **Seven boolean settings: five default to on, two default to off.**

| Key | Default | What it does | Risk |
|---|---|---|---|
| `capture` | on | Turns short human statements ("remember: …", "I prefer …") into proposals | The rule **blocks**, it does not redact; private text that misses the pattern is recorded as is |
| `autoRecall` | on | Records the current user message as the cue source; on a match, injects related gists or full text (≤1200 characters per turn) | Relevant but outdated content can enter the context; with it off, no new cues are produced, while the gist index and "last time" block remain |
| `autoAccept` | on | Proposals from "AI 提议" and "用户消息 · 自动提议" become confirmed memories immediately | Wrong facts written by the model enter the index and recall; a human must review, doubt or archive them. A clash on an existing fact key still stays pending (no silent overwrite); manual entry and Markdown import stay pending |
| `journal` | on | Writes user and assistant messages to the journal (messages matching the sensitive pattern are skipped entirely) | Conversation text lands on disk in plaintext |
| `index` | on | The resident gist index (one gist per memory, not full text) | With it off the model sees no memory list and must use `zhiye search` explicitly; the cued block and "last time" block are unaffected |
| `pinInject` | off | Whether pinned entries are injected with full text every turn: off means pinned entries still appear as gists; on adds a separate "pinned memories" block, each body up to 600 characters and the block budget 1600 characters, and removes those entries from the gist index to avoid duplication | Up to roughly 1600 extra characters of context per turn; with many pinned entries only the most recently updated ones that fit are included; the rest do not appear in the prompt and need `zhiye search` / `zhiye read` |
| `governance` | off | Governance: false (default) only records the audit ledger; true enforces roles and explicit grants for HTTP write actions | Record-only by default; enforcement covers only HTTP writes, not tool or phone-panel writes; the caller self-reports its identity, there is no authentication |

Where to change them:

- Web settings page: capture, auto-recall, AI auto-accept.
- Phone panel settings: capture and auto-recall work; **the "AI 自主入库" button does nothing on the phone**.
- `journal`, `index`, `pinInject` and `governance` have no UI on either end; use the HTTP `settings` action.

Environment variables:

| Variable | Purpose |
|---|---|
| `DSH_HOME` | Library directory is `$DSH_HOME/zhiye`, default `~/.dsh` |
| `ZHIYE_API_TOKEN` | When set, the HTTP API requires an equal `X-Zhiye-Token` header. Mandatory when exposed through a reverse proxy |

## Privacy boundary

- Data lives only in `$DSH_HOME/zhiye` on the host: files 0600, directory 0700, **plaintext, not encrypted**.
- By default the only memory content reaching the model each turn is the gist index (≤25 lines / 1200 characters), the cued gists or text (≤1200), the "last time" block (≤600) and a one-line footer; **never the full memory text**. Full text is fetched only when the model calls `zhiye read`; the `search` tool returns at most 6 excerpts. With `pinInject` on, pinned entries' full text enters the context as a separate block (≤600 characters each, ≤1600 for the block).
- Extension data (`skills.json`, `todo.json`, `prompts.json`, `governance/`) is plaintext on the same host; the governance ledger records the self-reported actor, action, track, entry and version of HTTP writes, and is not included in backup or sync.
- Never recorded automatically: subagent messages, plugin-injected messages, and messages matching the sensitive pattern (passwords, keys, verification codes, tokens, long random strings, links). The rule blocks rather than redacts — do not write private content into conversations.
- Verification status can only be set by a human; the AI cannot verify itself.
- No network by default; sync happens only when started explicitly, over https only, relayed by the local server, with the token used for that one request; whole bundles are exchanged and only merged, never deleted.
- No cloud sync or real-time multi-device sync.
- Full details: [docs/privacy.md](docs/privacy.md).

## Known limitations

- **Not packaged yet**: `package.json` says `2.0.0-rc.2`, and the repo ships source only, no `.tgz`. Run `npm pack` yourself if you need an archive.
- **Version matrix**: the host range declared covers 0.2.x and 0.3.x. The combination actually exercised is host `0.3.0-rc.1` (Node 24.22.1) with CLI `0.2.2-rc.5`; other combinations — notably a 0.2.x host — have not been verified one by one. Long-running concurrency has not been stress-tested.
- The phone panel has **no graph and no sync**, and no governance / skills / todos / prompt templates; those live on the Web side or over HTTP only. The "AI 自主入库" button does nothing on the phone — only capture and auto-recall are switchable there.
- When the remote host has no dsh-Go bridge, the phone shows no native panel and can only "open in the Web UI"; the native panel exists only on the phone's own engine.
- `journal`, `index`, `pinInject` and `governance` have no UI on either end; use the HTTP `settings` action. `journal.prune()` has neither an HTTP action nor a UI.
- Extension modules (governance, skills, todos, prompt templates) are wired into the model tool and HTTP API but have no Web / phone UI. Governance does not authenticate: the caller self-reports its identity; it provides permission decisions and a traceable ledger. It only records by default, and even with `true` it enforces only HTTP write actions — tool and phone-panel writes bypass it. The governance ledger is not backed up or synced.
- `pinInject` is off by default; turning it on costs up to ~1600 characters of context per turn. With many pinned entries only the most recently updated ones that fit the budget are included; the rest are also removed from the gist index, so they do not appear in the prompt and need `zhiye search` / `zhiye read`.
- Sync: manual pull / push only; the remote must be https and (behind a reverse proxy) set `ZHIYE_API_TOKEN`; the browser does not make cross-origin requests, the local server requests the remote on its behalf. There is no sync CLI, and `pull()` / `push()` in `lib/sync.js` must be called by your own script. Sync covers memory partitions and the journal only, not settings, skills, todos, prompt templates or the governance ledger. No cloud sync, no real-time multi-device sync.
- The test script is whatever `scripts.test` in `package.json` says. On Node 20, `node --test` aborts when a listed file is missing, while Node 22 and 24 only warn — keep that in mind when adding test files.
- The dsh-go checker's `--load` needs Node ≥ 22.15; CI runs manifest and package checks only on Node 20. GitHub-hosted runners usually lack the checker (it ships with dsh-Go), in which case CI warns and skips that step.
- A small personal library is read as whole JSON partitions; limits such as 10000 rows per partition are hard caps, not performance promises.
- **Weak models may echo injected gists.** `index` is on by default and injects up to 25 gists per turn (1200-character budget); flash-class models may copy those entries verbatim into the reply. This is a model instruction-following issue: prompting can lower the odds but not remove them — turn `index` off or use a stronger model. The "automation switches" check in `zhiye doctor` reports the current injected character count; check it first when debugging.

## Roadmap

- Phone panel: add graph, sync, and more settings.
- Add Web / phone UI for the extension modules, keeping governance record-only by default.
- A sync CLI and clearer remote-deployment notes.
- Long-running concurrency testing and multi-host deployment verification.

Explicitly not planned: injecting all memories every turn; cloud sync; real-time multi-device sync.

## Development and testing

```sh
npm test
export ZHIYE_KIT="${DSH_HOME:-$HOME/.dsh}/skills/dsh-go-plugin/kit"
node "$ZHIYE_KIT/bin/check.mjs" . --load --lang zh
node lib/backup.js backup ./my-backup.json
```

Tests only create temporary libraries under `os.tmpdir()` and never write `~/.dsh/zhiye`. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Documentation

- [docs/architecture.md](docs/architecture.md): modules, disk layout, read/write paths, prompt budgets
- [docs/api.md](docs/api.md): HTTP API, model tool, dsh-Go native UI, CLI
- [docs/privacy.md](docs/privacy.md): what is stored, what reaches the model, what is never recorded, known gaps
- [docs/migration.md](docs/migration.md): migrating from older Zhiye and other memory tools
- [DESIGN.md](DESIGN.md) · [CHANGELOG.md](CHANGELOG.md) · [SECURITY.md](SECURITY.md)

## License

[MIT](LICENSE)
