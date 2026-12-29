---
status: accepted
date: 2026-12-29
---

# Comment Threads live in the session tree and the agent answers them through a tool

Comments used to be flattened into the prompt text in the browser, so nothing downstream could
tell them apart or attach an answer to one of them. A Comment Thread now travels as structured
data next to the prompt, the Worker renders it as text for the model, and the Coding Agent answers
with a `reply_to_comment` tool call inside a normal Turn. Threads are never stored as objects:
they are projected from the active branch of the Pi session tree, which stays the only store of
session history ([ADR 0019](./0019-coding-agent-message-identity-and-session-turn-files.md)).

Implementation is specified in `.scratch/coding-agent-comment-threads/spec.md`.

## Considered Options

- **A Postgres table for threads.** Easier to query, but it would have to be kept in step with
  Message Edits and Abandoned Branches. A thread could then outlive the Turns the agent remembers.
- **Markers inside the chat response, parsed into replies.** No new tool, but it depends on the
  model reproducing a format, and a malformed marker loses the reply or leaks into the chat.
- **A side conversation per thread.** Answers arrive in parallel, but the main agent would not know
  what was agreed, and two agents could edit the same Repository at once.

## Consequences

- A Message Edit drops whatever was written in the abandoned Turns with no thread-specific code,
  including replies to and resolutions of threads that began earlier.
- Threads belong to one Coding Agent Session. Listing them across sessions would mean reading every
  session file.
- Replies carry the earlier messages of their thread to the model, because compaction may have
  removed them from its context. This repeats some tokens on purpose.
- Anchors are immutable. Where a file thread sits now is computed when the file is viewed, and a
  thread whose code is gone is shown as outdated instead of being rewritten.
- Comment drafts that have not been sent stay in the browser, as in
  [ADR 0021](./0021-coding-agent-transcript-projection-url-file-browser-and-commentable-markdown.md).
