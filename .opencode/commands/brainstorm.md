---
description: Explore options in a back-and-forth discussion before planning.
agent: feature-lead
---

Call `session_artifact_current` first.
If there is no active feature yet, choose a short feature slug and treat this stage as candidate state only.
Start with @context-gatherer.
Use @project-planner and @explorer-agent to gather constraints and options.
Ask the involved agents to present the best default, the tradeoffs, and the open questions.
Do not create the full planning bundle here unless the user explicitly asks for it.
Before finishing, call `session_artifact_update` to record the recommended path, open questions, next step, and stage `brainstorm`.
Return one recommended path, the key tradeoffs, the open questions, and the clearest next step into `plan`.
