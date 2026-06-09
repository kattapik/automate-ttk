---
description: Create structured task breakdowns and spec artifacts.
agent: feature-lead
---

Call `session_artifact_current` first.
Promote the active feature into planning state if it is still in brainstorm state.
Start with @context-gatherer.
Call `session_artifact_handoff` for `system-analyst` before delegating.
Use @project-planner to break the work into atomic tasks.
Use @system-analyst to write brief.html, spec.html, task.html, notes.html, and status.yaml.
Call `session_artifact_update` to set stage `planning`, owner, handoff target, approved scope, risks, and next step.
If the `submit_plan` tool is available, call it with the final plan HTML before returning. If the plan is denied, incorporate the feedback and resubmit.
Return the ordered plan, dependencies, exit criteria, and the approval result (approved/changes requested).
