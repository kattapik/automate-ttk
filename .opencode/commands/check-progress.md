---
description: Check current progress, changed files, remaining work, and the best next step from status.yaml plus git-aware evidence.
agent: feature-lead
---

Start with @context-gatherer.
Call `session_artifact_current` first.
Read `status.yaml` first as the live execution source of truth.
Treat `status.yaml.status` as one of: `brainstorm`, `planning`, `implementation`, `verification`, `review`, `done`, `blocked`.
Then inspect the current working state and reconcile `status.yaml` with git-aware evidence: status, diff summary, staged vs unstaged changes, and recent commits if useful.
If `status.yaml` and repo evidence disagree, call out the mismatch explicitly.
Summarize the work in this format:
- Current status
- Done
- Changed
- In progress
- Remaining
- Risks or blockers
- Next best step
Keep it concrete and decision-ready.
Do not give a generic status report; tie each point to visible evidence in the repo.
