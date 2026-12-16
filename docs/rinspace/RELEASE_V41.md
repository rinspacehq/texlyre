# v0.13.2-rinspace.41 release scope

The managed toolbar shows a labeled primary Publish button. The action stays
available while a publication runs so authors can reopen its progress.

Managed articles and books can start as untitled drafts. The editor displays
the content number as a placeholder and requires a title before publication.
Compact author manifests use the bound repository identity. The editor checks
legacy identities and protects pending or conflicting Git changes to the
manifest before saving publication settings.

Markdown books take their display title from rinspace.yaml. Keep main.md as
the ordered chapter list. A chapter can use a leading level-one heading.
Managed body shortcuts produce level-two or level-three sections. Existing
source and code samples remain intact.

## Migration

Deploy compatible manifest readers before creating compact repositories.
Keep legacy project history and local drafts. No account, database or TeX Live
migration is required. The existing Markdown writer remains at v0.3.6.

## Rollback

Stop new compact draft creation first. Preserve dual-format readers and all
existing repositories, browser drafts and Git history. Use a compatible
forward fix for projects already written in compact form. The previous
v0.13.2-rinspace.40 artifact only supports legacy manifests. Its source is
f27ef888e3f0247a79090ba68941d1b801237835 and its archive SHA-256 is
8a32b14d3c063c9d019b6fb1fdd73a76e656435fca93d068741390548538f831.
Use fixed consumer locks and the protected product rollout for any rollback.
