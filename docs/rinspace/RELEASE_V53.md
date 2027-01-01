# v0.13.2-rinspace.53

The managed Publish dialog keeps the main actions visible on short screens.
Authors can edit the title and synopsis alongside the cover and review
source access separately from publication status. Cover previews use the
same aspect ratio as the exported image.

When a tag search has no exact match, authors can create a tag with a
usage scope and optional parents. The editor checks for conflicts and
adds the tag once the service confirms activation. Returning to the
publication restores the author's edits. Tag creation is a separate
operation and can finish even if publication is cancelled.

## Browser verification

Check an article and a book on desktop and mobile. Search for an existing
tag and a new name, return to the manuscript, and check the saved selection.
Exercise duplicate names, request retries and delayed activation in isolation.
Check both cover crops and the draft and publication controls.

## Migration

No data, account, runtime or schema migration is required.

## Rollback

Restore v0.13.2-rinspace.52 from cd12904714397d747974a5547e000707f9f8ce9a
through the protected product rollout. Its editor archive SHA-256 is
8530e226ad8b8f060ec32002d14266362eb51ce4401ab7ac812879d1fc43c9a7.
