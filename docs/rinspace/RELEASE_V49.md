# v0.13.2-rinspace.49

A complete error from the assistant service now ends the request and clears
its preview. A lost connection still uses the original receipt for recovery.

## Browser verification

Return an unavailable service error after dispatch. Check that the error
is shown once and that no second model call or project write occurs.
Disconnect a different request before its final frame and check recovery.

## Migration

Use the reviewed editor archive with the existing versioned turn API.
There are no database, account, provider or TeX Live changes.

## Rollback

Restore v0.13.2-rinspace.48 from 2b165081c47467424c41393273c4e19101560032
through the protected product rollout. Its editor archive SHA-256 is
e868501647d9d3dc75667432cc152e6e20570a30a51a8945cadb6b78127ed4a2.
Keep unresolved receipts until their original operations have been checked.
