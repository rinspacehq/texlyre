# v0.13.2-rinspace.51

Managed Markdown article edits keep headings at levels two and three in
both source and visual views. Parallel checkout writes now share the same
parent directory. Existing duplicate directory records display once.

## Browser verification

Create an article, insert headings in source and visual views, and reopen
the saved draft. Verify the heading levels and preserve fenced examples.
Open a book and confirm that chapter titles retain their first heading.
Check the directory tree immediately after checkout and after refresh.

## Migration

No schema or account changes are needed. Opening a file does not migrate
its text. The file tree leaves existing storage records intact.

## Rollback

Restore v0.13.2-rinspace.50 from 8a657b3d2b33ea42968bb37233ff91a0a058be9e
through the protected product rollout. Its editor archive SHA-256 is
84e5a7c9cf53693e06ad555387f9853e1113d4e5a647796ed426e0ad65ddf062.
