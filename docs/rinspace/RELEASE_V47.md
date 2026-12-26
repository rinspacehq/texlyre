# v0.13.2-rinspace.47

The assistant can quote selected text from source and visual editors,
render mathematical Markdown, page through long reads and review text
edits. Ask and Plan limit tools to reading. Edit keeps the existing
write policy and prompts before each push. The Git commit guard checks
the task's own changes and rejects mixed work.

## Browser verification

Select a formula, ask about it, and verify that the question contains
only the selected excerpt. Switch to Edit and change a passage. Type
elsewhere, undo that passage, and check that the manual edit remains.
Switch back to Ask after an edit and check that no write tool runs.
Verify that a new task never automatically submits a previous draft.

## Migration

Deploy the matching Agent API with support for the optional readOnly
field before activating this editor. No database or TeX Live migration
is required. Drafts and conversation excerpts are scoped to the project
and account in session storage. Undo history is held in panel memory.

## Rollback

Restore the reviewed v0.13.2-rinspace.46 consumer lock through the
protected product rollout. Its source is a1ce72963c52ccc631dde6bd4c38c6fd5b18d67e
and the archive SHA-256 is d6f7e4d5e70c2b48238630c16b5620d489fa8a0bc069234c1c0b1605ef543ef5.
