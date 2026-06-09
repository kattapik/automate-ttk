---
description: Archive the finished work as a concise summary record instead of copying the full bundle.
agent: archiver
---

This command can be used whenever a slice of work is done and worth preserving, even if the wider feature keeps moving.
Call `session_artifact_current` first.
Call `session_artifact_archive_check` before doing anything else.
Call `session_artifact_repo_delta` before finalizing and stop if the summary would drift from the working tree.
If the feature is not ready, explain the exact blockers and stop.
If the feature is ready, load `context-archive`, `archive-writing`, and `session-closeout`.
Call `session_artifact_review_packet` and `session_artifact_changed_files` before writing the summary.
Summarize what was implemented, what changed, what was verified, and any remaining follow-up.
Then call `session_artifact_finalize` with that summary.
Return the archive path and the archived summary.
