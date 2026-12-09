# TeXlyre v0.13.2-rinspace.39

Publish restores expired Native access during the Git session handoff. Gitea can
still accept its runtime cookie while the following branch-head metadata read
rejects expired Native access. That safe read now restores the official session
and retries once. An explicitly rejected SSO binding also restores and retries
once with the current CSRF proof.

Recovery requires the same actor, parent session, session epoch and identity
version. Genuine sign-out, account replacement and cancellation remain guarded.
Uncertain SSO failures, other HTTP statuses and Git writes are not replayed.
Local manuscripts and Publish form values are retained.

## Migration

No project, database, account or credential migration. Preserve local drafts,
file storage and Git history. Markdown writer stays fixed at v0.3.6. Reader,
voice, models, billing, Agent services and the TeX Live runtime do not change.
Public release availability does not activate the private product lock.

## Rollback

Restore the exact previously accepted v0.13.2-rinspace.38 editor artifact and
its private consumer lock through the protected product rollout. Preserve
project files, local drafts, repositories and credentials. Keep the separate
TeX Live runtime, Reader and Agent services. Do not substitute a mutable branch
or rebuild an older release from current source.
