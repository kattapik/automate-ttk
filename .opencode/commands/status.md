---
description: Check project health, docs, and operating readiness.
agent: feature-lead
---

Call `session_artifact_current` first.
Call `session_artifact_repo_delta` before summarizing status.
Start with @context-gatherer.
Use @explorer-agent to map the repo and conventions.
Use @test-engineer and @devops-engineer when quality signals are needed.
Reconcile the artifact state with repo evidence. If they disagree, call out the mismatch explicitly.
Summarize the health, risks, missing docs, and next step.
