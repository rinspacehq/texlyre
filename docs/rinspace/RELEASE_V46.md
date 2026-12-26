# v0.13.2-rinspace.46

The writing assistant accepts a single leading slash when reading a file
shown in the project tree. Editing still requires the project-relative
path and the current file baseline. The panel explains repeated searches,
full context and temporary service failures in Chinese.

## Browser verification

In a managed test project, search for text and read the displayed path
`/main.md`. Check that the assistant reads the file once and reports the
correct line count. Verify that traversal and private files stay blocked.
Check that repeated-search and context errors do not trigger network retries.

## Migration

Use the matching Agent API for the specific search and context messages.
No browser storage, Git or TeX Live migration is required.

## Rollback

Use the protected product rollout with the v0.13.2-rinspace.45 consumer
lock. Its source is edd942ea6a3930c90cdcb01ebe06110aa09d5a82 and the
archive SHA-256 is bfd4a6d0624a54fb4da743ea723f8bb69d7b765bb069e3ba9876f79b74f93085.
