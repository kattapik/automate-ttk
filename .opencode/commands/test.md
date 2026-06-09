---
description: Run and generate tests for the codebase.
agent: feature-lead
---

Call `session_artifact_current` first.
Call `session_artifact_handoff` for `test-engineer` before delegating.
Call `session_artifact_changed_files` and `session_artifact_acceptance_criteria` before choosing test scope.
Start with @context-gatherer.
Read the approved bundle and current `status.yaml` first.
Use @test-engineer to verify the acceptance criteria, changed behavior, and highest-risk nearby paths.
Load the `cross-model-regression` skill when the user wants a multi-agent regression sweep or cross-model verification.
If a bug surfaces, hand the failing case to @developer.
Call `session_artifact_update` to set stage `verification`, capture verified scope, failing paths, and the next verification step.
Return what was verified, any coverage gaps, failing paths, and the next verification step.
