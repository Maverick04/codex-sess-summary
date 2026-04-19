---
name: sess
description: Use when the user mentions `$sess`, asks to summarize the current Codex session, asks what was done in previous Codex sessions, or wants to find and resume earlier work from the local session index.
---

# sess

Use this skill for two workflows:

1. A short manual summary of the current session.
2. Looking up and resuming previous Codex sessions.

## Current session summary

When the user invokes `$sess` by itself, or clearly asks to summarize the current session:

1. Reply with exactly one line.
2. Start the line with `SUMMARY: `.
3. Summarize the work outcome, not the chat mechanics.
4. Do not add bullets, preamble, or follow-up text.

Example:

```text
SUMMARY: Built a Codex plugin that auto-indexes sessions on Stop hooks and keeps `$sess` for manual summaries and recall.
```

## Previous session lookup

When the user asks about previous work, history, or resume, query the local session index first.

For recent sessions in the current project:

```bash
node ../../scripts/session-indexer.js recent --cwd "$PWD" --json
```

For a keyword search:

```bash
node ../../scripts/session-indexer.js query "hooks summary plugin" --cwd "$PWD" --json
```

Then answer concisely with:

- short session id
- updated time
- summary
- `resume_command`

Prefer same-`cwd` sessions unless the user clearly asks for a global search.

## Notes

- Auto indexing runs when this repo or user config installs the matching `hooks.json` bridge. Do not ask the user to refresh the index manually.
- Manual summaries captured from `SUMMARY: ...` take precedence over auto summaries.
- The default index path is `~/.codex/memories/session-index.jsonl`.
