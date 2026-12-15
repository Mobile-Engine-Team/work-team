---
name: multica-sessions
description: "Use when you need collaboration session (room) context: list/get sessions, read messages, create or update sessions. Chat messages are read-only via CLI."
user-invocable: false
allowed-tools: Bash(workteam *), Bash(multica *)
---

# Collaboration sessions

`workteam` is the product CLI (same binary as `multica`). Use it for sessions,
issues, projects, and members. Prefer `workteam` in this product.

## Session commands

| Command | Purpose |
|---|---|
| `workteam session list [--q=…]` | Sessions you can see |
| `workteam session get <id>` | Title, members, linked tasks (no full message dump) |
| `workteam session messages <id> [--limit=50]` | **Read-only** message history |
| `workteam session create --title … --member …` | Create a session |
| `workteam session update <id> --title … --revision N` | Update title/members |

## Hard rules

1. **Messages are read-only.** Never invent a send/edit/delete message CLI call.
2. Speaking in a session or task 盖楼 uses the product UI / comment APIs, not this skill.
3. When the prompt gives only `session_id` / `task_id`, self-fetch with
   `session messages` or `issue get` before answering referential questions.
4. Visibility follows your token: do not guess private DM content you cannot read.

Unified Work capabilities: `workteam search <keyword>` searches visible business
objects; `workteam blueprint get|update <project-id>` reads/edits a draft with
revision checking. `session list --kind=all` includes your own agent-chat and
workbench conversations; `session get|messages <id> --kind=agent-chat|workbench`
reads their owner-scoped context. Task comments use `issue comment list|add|delete`.
