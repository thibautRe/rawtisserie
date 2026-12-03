---
name: housekeeping
description: Go through the open GitHub issues and NOTES.md, fix what's small and worth it, record bigger items in the roadmap, and close or annotate the sources. Use when the user runs /housekeeping or asks to go through issues and notes.
---

# Housekeeping

Work through the project's open requests: GitHub issues (`gh issue list --state open`) and
the lines under "Bug/feedback requests" in `NOTES.md` (gitignored: local only, never
committed). Each one ends up **fixed**, **recorded in the roadmap**, **declined**, or
**left for the user** to decide.

## 1. Gather

- `gh issue list --state open --json number,title,labels,createdAt`, then
  `gh issue view N --json title,body,comments` for each (plain `gh issue view` can fail on
  this repository's deprecated Projects field).
- Read `NOTES.md`. One line (or bullet with its sub-bullets) is one request. A request may
  hold several asks: treat them separately.
- `git log --oneline -40` and `docs/ROADMAP.md`, for what's already done or planned.

## 2. Triage each request

1. **Already done?** Look for it in recent commits (`git log --grep`, `git log -S`) and in
   the code, and check that the behaviour is actually fixed, not just touched. A done
   request is closed (an issue: a short comment naming the commit, then
   `gh issue close`; a note: remove the line).
2. **Already planned?** If the roadmap has it, treat it as recorded (step 4) and say where.
3. **Worth doing?** Weigh what it brings against what it costs: code and UI it adds,
   maintenance, how it fits the app's design and CLAUDE.md's rules, and whether it
   conflicts with planned work. Not every request should be built. Most small fixes are
   worth it. When it's a real judgement call (product direction, a feature that adds a
   lot of surface, something the user may disagree with), **ask the user**, with your
   recommendation, rather than deciding alone. Group these questions instead of asking
   one at a time.
4. **Does it fit this session?** Small fixes and features (roughly under a day of work)
   are done now. Bigger ones go in the roadmap.

Present the triage as a short table (request, verdict, why) before acting on it, and
let the user correct it if they want to, unless they asked you to go ahead unattended.

## 3. Fix the small ones

- One commit per request (or per closely related group), following CLAUDE.md: run the
  checks the change calls for (tests, `typecheck`, the browser tests it names), update
  the docs it names.
- A commit fixing a GitHub issue says `Fixes #N` in its message (`Closes #N` for a
  feature). GitHub closes the issue when the commit reaches `main`, the default branch:
  no comment needed for those.
- A fix for a `NOTES.md` line: remove the line once the fix is committed.

## 4. Record the bigger ones in the roadmap

- Bigger items are planned with the roadmap items they touch: add to an existing item
  when it's the same area, otherwise add a new numbered item in the matching milestone
  (next free number there; numbers are never reused), with a size (S/M/L/XL as the
  roadmap defines them), what it is, and what's open. Follow the roadmap's tone: short,
  concrete, decisions and open questions rather than tasks.
- Commit the roadmap change (`docs(roadmap): …`), mentioning the issue (`#N`, without a
  closing keyword: the issue stays open until it's built).
- **From an issue:** comment on it saying where it fits, e.g. "Planned as roadmap item
  8.20 (Trash filters), next to 8.18's sharing work." Start the comment by saying it was
  written by Claude (e.g. "_Claude here, going through open issues:_"). Never give a date,
  an order of delivery or an estimate of when it will be done.
- **From NOTES.md:** remove the line once it's in the roadmap.

## 5. Declined requests

Requests you (with the user's agreement) decide not to build: for an issue, comment why
(written by Claude, as above) and close it as not planned
(`gh issue close N --reason "not planned"`); for a note, remove the line.

## 6. Wrap up

Report what was fixed (commits), recorded (roadmap items), declined, and left for the
user, with the questions still open. Pushing is asked, as always: issues close only once
the commits with `Fixes #N` are pushed to `main`.
