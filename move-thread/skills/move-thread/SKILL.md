---
name: move-thread
description: "Move BB conversations between projects safely using multi-stage verified export, rewrite, and import."
---

# Move thread between projects

Use `bb move-thread` when the user wants to move an existing BB thread into another project (including Personal).

## Commands

- `bb move-thread projects [--json]` — list available destination projects (including Personal).
- `bb move-thread move <thread-id> <project-id-or-name> [--original archive|delete] [--dry-run] [--json]` — move a thread to another project with 3-gate verification.
- `bb move-thread history [--limit N] [--json]` — inspect recent verified thread moves.

## Verification workflow

1. For sensitive threads, run `--dry-run` first to verify preconditions and archive rewrite integrity without mutating BB state.
2. Run `bb move-thread move <thread-id> <project>` (default `--original archive` keeps the original safely archived; pass `--original delete` if requested).
3. Active/running threads, threads with queued messages or running background tasks, hidden side-chats, and parents with unarchived children are refused by Gate 1.
4. Do not delete queued messages or stop work to get past Gate 1 unless the user asks. You cannot move the thread you are running in; point the user to **Move to project** in its menu.

## After a move

The moved thread has a new ID; report it as `@thread:<new-id>`. Only the moved thread can continue the agent session. An unarchived original can be read but not continued.
