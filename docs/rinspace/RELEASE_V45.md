# v0.13.2-rinspace.45 release scope

Publish distinguishes temporary PDF compiler unavailability from problems
in the manuscript. Authors can reopen the panel to check the pending
revision and retry a failed publication after the service recovers.

## Browser verification

Edit a private book, fill in the title and description, then publish.
Reopen Publish while the PDF is processing. Check that both fields still
match the submitted revision. If the compiler is temporarily unavailable,
verify that the panel reports the service problem and confirms that the
source is saved. Retry the same revision after recovery and verify the
published reading copy and PDF.

## Migration

Deploy with the matching project management and publication progress APIs
to retain pending metadata and support retries. The editor needs no browser
storage migration, Git rewrite or TeX Live runtime change.

## Rollback

Restore v0.13.2-rinspace.44 through the protected product rollout using
its fixed consumer lock. The source is
0c51891ed91694457e0ff8f2ab9f5ac89498168f and the archive SHA-256 is
ff521265a6b0fdc63989a53f1c27a577ec3c3ff91c78c3565d4923c02f416638.
Existing manuscripts and Git history are preserved.
