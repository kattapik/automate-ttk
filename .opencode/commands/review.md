---
description: Review code against the spec, standards, and quality gates.
agent: feature-lead
---

Call `session_artifact_current` first.
Call `session_artifact_handoff` for `pr-reviewer` before delegating.
Call `session_artifact_review_packet` before review so the reviewer can compare code against the approved scope without reloading the full bundle.
Call `session_artifact_repo_delta` before review and flag any mismatch between artifact state and git state.
Start with @context-gatherer.
Read the approved bundle and current `status.yaml` first.
If the change touches sensitive paths, insert @security-auditor first.
Hand the change to @pr-reviewer to compare implementation against the approved spec, task scope, and quality gates.
If changes are requested, loop back to @developer.
Call `session_artifact_update` to set stage `review` and record the review outcome, next owner, and next step.
If the change is approved, recommend the `archive` command as the next step.
Return APPROVED or CHANGES REQUESTED with actionable feedback.
