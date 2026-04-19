# codex-sess-summary

`codex-sess-summary` is a local Codex plugin plus a repo-level hook bridge that keeps a session index up to date and exposes a short `$sess` skill for manual summaries.

## What it does

- Auto-indexes sessions on `Stop` hooks into `~/.codex/memories/session-index.jsonl`
- Preserves manual summaries when you invoke `$sess`
- Injects recent session context on startup and history hits for recall-style prompts
- Supports local lookup with `recent`, `query`, and `show`

## Repo layout

- `.agents/plugins/marketplace.json`: local marketplace entry
- `.codex/hooks.json`: repo-level hook bridge
- `plugins/codex-sess`: plugin bundle

## Prerequisites

1. Install Node.js
2. Enable Codex hooks once:

```bash
codex features enable codex_hooks
```

## Install

Add the repo as a local plugin marketplace:

```bash
codex marketplace add /path/to/codex-sess-summary
```

Then install or refresh the `Codex Sess` plugin from `/plugins`.

## Enable repo hooks

Open Codex in this repo so it can load the repo-level `.codex/hooks.json`.

The hook bridge runs:

```bash
node ./plugins/codex-sess/scripts/session-indexer.js
```

## Usage

- `$sess`: write a one-line manual summary for the current session
- Ask about earlier work: Codex will search the local session index and suggest `codex resume <session_id>`

You can also query the index directly:

```bash
node plugins/codex-sess/scripts/session-indexer.js recent --cwd "$PWD" --json
node plugins/codex-sess/scripts/session-indexer.js query "hooks summary plugin" --cwd "$PWD" --json
```
