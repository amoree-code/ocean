---
name: handoff
description: Write handoff.md, a six-part continuation packet, so a fresh session can pick up the work.
version: 2.0.0
category: core
---

# Handoff

Write `handoff.md` to a fixed place, so the next session always knows where to look:

- A task is open: `04-projects/<category>/<project>/tasks/<ID>/handoff.md`.
- No task: `~/ocean/01-daily/sessions/handoff.md`.

Overwrite the file; do not make dated copies. When done, print on its own line
`Written: <full absolute path>`. The next session reads that same path first
(open task folder, else the `01-daily/sessions/` one).
A portable continuation packet, not a transcript. Use exactly these six sections, in order:

```markdown
# Handoff

## 01 The goal
One or two lines: what we are trying to achieve, and for which project or task.

## 02 Where things stand
Current state in a few lines. Say what was verified (you ran it) and what is assumed.

## 03 Files involved
Paths that matter, one line each with why. Point to files; do not paste their contents.

## 04 What changed
Edits, commits, decisions made this session. Note anything uncommitted.

## 05 What failed + why
Attempts that did not work and the cause, so the next session does not repeat them.
Write "Nothing failed." if so.

## 06 Next step
The one concrete next action, plus the exact command(s) to verify it.
```

Never include credentials, tokens, cookies, private documents, or unnecessary session ids.
