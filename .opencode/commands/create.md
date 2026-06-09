---
description: Build new features, components, or project slices with a spec-driven flow.
agent: feature-lead
---

Call `session_artifact_current` first.
Call `session_artifact_handoff` for `developer` before delegating.
Call `session_artifact_acceptance_criteria` when the implementation target needs a tight contract.
Start with @context-gatherer.
Read the approved compact context bundle first: brief.html, spec.html, task.html, notes.html, and status.yaml.
If the bundle is missing or materially unclear, stop and use `plan` before implementation.
Hand implementation to @developer.
Call `session_artifact_update` to set stage `implementation`, the current owner, files of interest, and next step.
If the work touches sensitive paths, add @security-auditor before approval.
Close the loop with @test-engineer and @pr-reviewer.
If the work is approved, use the `archive` command to preserve the finished bundle.
