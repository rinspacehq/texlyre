# v0.13.2-rinspace.54

The Rinspace App can open an existing managed article or book in TeXlyre.
On small screens, the editor makes room for the keyboard and keeps formatting
and source shortcuts accessible. The Markdown catalog uses a compact list
and the actual first chapter path. Existing file formats are unchanged.

## Browser verification

Check all three source formats for articles and books. Verify that the App
receives a local checkpoint when backgrounded and requests synchronization
when leaving a private draft. A diverged Git history, pending manual commit
or edited manifest must remain on the device for review. Check that an
ordinary browser and a mismatched workspace cannot activate the bridge.

## Migration

There is no data or schema migration. Enable the corresponding browser
session exchange before distributing an App that uses this workspace.
Desktop users can continue to open managed projects normally.

## Rollback

Withdraw the new App preview before restoring v0.13.2-rinspace.53 from
0b886aed40819feceb17834eba5bf4034caeb945 through the protected product rollout.
Its editor archive SHA-256 is
6d9d73baa2c16ebed45c2badc97f205d533d40656a6d35f8fc2fecb46dafaaa4.
Retain local project storage and the remote repositories.
