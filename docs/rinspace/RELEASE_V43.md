# v0.13.2-rinspace.43 release scope

The managed editor places the agent next to Publish at the right edge.
Both actions use the current theme. Markdown source and visual toolbars
fit commands to the available pane width and prioritize frequent actions
on narrow screens.

The project and publication forms show selected tags, the selection limit
and searchable results separately. Choosing a tag clears the results.
Search ignores stale responses and prioritizes exact matches.

## Migration

The existing tag endpoint remains compatible. Deploy the matching service
update to rank exact matches before limiting the results. No database,
repository, browser storage or TeX Live migration is required.
The Markdown writer stays at v0.3.6.

## Rollback

Restore v0.13.2-rinspace.42 through the protected product rollout using
its fixed consumer lock. The source is
5342dbc688c063270f639ecca01c50b9f275dd45 and the archive SHA-256 is
0509dc52158655a2f716c3fa59675ad81b53e779dbfe336a71cbf5493abbd1b7.
Preserve drafts, Git history, tag bindings and both manifest formats.
