# v0.13.2-rinspace.42 release scope

Managed editing keeps the Publish button within reach on narrow screens.
The editor opens in the editing view on the first switch to mobile layout.
Returning to a wider window restores the saved desktop theme.

The publication panel shows when the current manuscript is waiting for PDF
generation or an automatic retry. Authors can reopen the panel to follow
progress. A failed compilation leaves the manuscript saved and allows another
submission. A successful publication still requires matching outputs.

## Migration

The status messages use optional author diagnostics. Deploy the compatible
publication service for detailed retry feedback. Existing manuscripts, Git
history and account settings are preserved. No database or TeX Live migration
is required. The Markdown writer stays at v0.3.6.

## Rollback

Use the previous v0.13.2-rinspace.41 artifact through the protected product
rollout with fixed consumer locks. Its source is
1744bc90449f5f2d10a93653211646b2d4f5e1a4 and its archive SHA-256 is
33420ed8463c9d198c3b16771925bb8a647c3a49bdd2af456abc98032944660a.
Preserve both manifest formats, browser drafts and repository history.
