# v0.13.2-rinspace.40 release scope

TeXlyre publishing reliability and progress improvements.

Fast-forward merges now update the working files and index before recording
the synchronized base. This prevents an older local manifest from reversing an
accepted publication and starting another render on the next save. Ordinary
non-forced checkout preserves concurrent edits and reports real conflicts.

An unchanged publication is confirmed against its exact active HTML/PDF revision
without another metadata write. Lost replies use bounded, same-authority reads
and account for delayed project projection. Safe-read deadlines and project cancellation cover response headers and the
complete JSON body. An absent PDF cannot confirm a published revision.
Unconfirmed results retain the
submitted intent and offer a read-only status check instead of blind resubmission.
Only an explicitly rejected metadata 401 may retry once after normal same-parent
session restoration with fresh CSRF. Uncertain writes and Git writes are not
replayed; genuine logout, replacement accounts/sessions and cancellation stop.

The panel shows saving, upload, queue and activation stages. Accepted processing
can continue after closing the panel. Failed status reads offer a separate check;
local synchronization warnings are distinguished from publication rejection.
Accepted form values survive stale metadata projections and closing/reopening.
A completed publication keeps a subsequent save disabled until its local receipt
finishes synchronizing, preventing a false remote-branch conflict.

## Migration

No database, account, credential or source-format migration. Preserve local
manuscripts and Git history. An existing copy left behind by the old merge bug
can use normal Git Pull after saving its local work; do not reset or force push.
Markdown writer stays fixed at v0.3.6. The TeX Live runtime, Reader, Agent,
models, voice and billing services are unchanged. This public artifact does not
automatically activate a private product consumer.

## Rollback

Use the exact previously accepted v0.13.2-rinspace.39 artifact, source
8edc204613123a2ef1274a514aa803bc204cf783, archive SHA-256
4de415bb25efc6684efc942dbc6eabe0bacab2d219bd853b404c507a7b0c92ff,
and its private consumer lock through the protected product rollout. Preserve
project files, drafts, repositories and credentials. Do not consume a mutable
branch or rebuild the prior release from current source.
