# v0.13.2-rinspace.36 release scope

Keep the Markdown article/book workbench introduced in v0.13.2-rinspace.35. Insert
Quiver diagrams as separate paragraph blocks after the current text block,
without splitting headings or leaving an empty title. Preserve image alt text,
relative project assets, mathematical content and authored text. The existing
Markdown writer, Cline package and TeX Live runtime remain fixed and unchanged.

## Migration

No project or account migration. Keep existing browser drafts and repositories.
The new insertion command uses the existing CommonMark image schema; it does not
replace diagrams or rewrite existing Markdown files.

## Rollback

Retain the currently installed editor release and its exact product lock. Revert
only the editor artifact using the established protected product rollout. Keep
project data, Git commits, model configuration, account limits and billing intact.
