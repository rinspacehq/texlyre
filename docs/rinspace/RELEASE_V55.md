# v0.13.2-rinspace.55

Managed projects in the Rinspace App use a compact toolbar and keep the
current line visible while typing. Markdown offers visual and source views,
direct actions for inline and display math, and a preview where space allows.
Drafts have separate actions to save and publish. The desktop view preference,
project formats, synchronization protocol and source visibility are preserved.

## Browser verification

Open an article and a book in each supported format. Check both orientations
with the keyboard up. In Markdown, edit an existing formula, cancel a change,
switch to source and back, then save and reopen the draft. Check the catalog
and draft actions. Check output for LaTeX and Typst and the ordinary desktop
editor separately.

## Migration

No database, project or App migration is required. Reopen the editor to
load the updated bundle after saving any local work.

## Rollback

Restore v0.13.2-rinspace.54 from 8107507ccd53d130fb035eed04ed70d0aa9d879e
through the protected product rollout. Its editor archive SHA-256 is
70dee9fc55c0cc9e2dfa9d59fa2430e2423fb16e60ff92bce159779493b1617f.
Keep local project storage, the App session bridge and Git repositories intact.
