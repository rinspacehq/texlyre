# v0.13.2-rinspace.48

The assistant keeps corrections and queued work distinct, recovers uncertain
turns by receipt, and can find chapters from the current document tree.
Search cancellation is scoped to a single request. The editor supports
selection edits, checks, scoped review, undo across reloads, local writing
preferences and a task view. Optional services require server capabilities.

## Browser verification

Try a second-chapter edit with the chapter closed. Add a constraint while
the request is running. Confirm the target and the preserved text. Ask a
read-only follow-up after editing, then reload and undo one change while
retaining intervening manual edits. Check that disabling the assistant
does not send a draft. The offline Chromium replay is documented in
scripts/rinspace/agent-replay/README.md.

## Migration

Deploy the compatible history projection and verified charging policy first.
Retain the existing project and account session storage. Only restore
confirmed actions. Users can inspect and clear local project data after
resolving pending receipts. Remote checks require a separately provisioned
store and executor. Private inference requires explicit authorization.
No TeX Live change is required.

## Rollback

Disable optional service capabilities and settle in-flight turns. Restore the
reviewed v0.13.2-rinspace.47 consumer lock through the protected product rollout.
Its source is 7db08b589115b700b34f957a4888f0b416355e8a and the archive SHA-256
is 21419fc31ec65a432d8372544386fd4d9f079874192be93e9d8f9e9ee22cb322.
Keep server history compatibility and preserve the newer pending records.
