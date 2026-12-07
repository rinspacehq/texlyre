# v0.13.2-rinspace.35 release scope

Markdown articles and multi-chapter books share the published MIT writing engine
0.3.6. Visual and source editing use the same project files, including mathematics,
frontmatter, assets and explicit Save All. Chapter operations update main.md and
real files. Rin can read and edit the current text without losing unsaved changes.

The Publish action sits immediately before Rin and uses the existing project
metadata panel. It saves and pushes the exact manuscript before requesting the
publication update, then checks source, body and PDF versions. Authors can inspect
and recover their own older browser drafts. Quiver keeps diagram source and SVG
as project assets through the existing first-party service.

## Migration from v0.13.2-rinspace.34

Adopt the complete reviewed archive, notices, SBOM, provenance and Corresponding
Source with the paired host entry and management API contract. Verify the same
0.3.6 package in both hosts. Keep the reviewed TeX Live runtime byte-for-byte.
Test real article/book authoring, chapter changes, Rin edits, publication and PDF
versions before accepting production. Existing Local, Git, LaTeX and Typst modes
and the original draft data remain available. No automatic draft replacement.

## Rollback

Restore the exact v0.13.2-rinspace.34 editor and prior Web entry artifact. Retain the
matching runtime binding and project/browser data. There is no database, wallet,
identity, model-policy or Reader migration in this release.
