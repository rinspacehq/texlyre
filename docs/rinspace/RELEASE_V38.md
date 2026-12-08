# TeXlyre v0.13.2-rinspace.38

Saving a draft keeps the Publish form available for further edits and reopening. A settled publication-progress response (204) now checks the exact active HTML and PDF revisions instead of waiting indefinitely. Publication polling restores an expired Native access session through the existing session flow. A success message still requires matching immutable source revisions; an earlier edition cannot satisfy a new publication.

The existing Markdown writer heading input rule is enabled for managed article main.md and chapters referenced by a valid book catalog. Typing `# ` in the first block creates H1; typing it in subsequent blocks creates H2. Existing source headings are preserved. Ordinary Markdown files retain their normal H1 behavior, and book catalogs and chapter titles remain separate.

## Migration

No project, database, account or credential migration. Preserve all local drafts, file storage and Git history. The dependency stays pinned to MIT Markdown writer v0.3.6; no duplicate plugin implementation is introduced. Reader, voice, models, billing and TeX Live runtime inputs do not change. Public source or release availability does not activate the private product lock.

## Rollback

Restore the exact previously accepted v0.13.2-rinspace.37 editor artifact and its private consumer lock. Preserve project files, local drafts, repositories and credentials. Keep the separate TeX Live runtime, Reader and Agent services. Do not replace the editor with a mutable branch or rebuild an older artifact from current source.
