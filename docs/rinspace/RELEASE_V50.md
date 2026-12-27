# v0.13.2-rinspace.50

Plan steps and review actions stay inside the sidebar as it changes width.
The checkboxes use the same 16-pixel size as other workbench controls.

## Browser verification

Open a plan with three steps. Select and clear a step, remove the last step
and check that the execution button is reachable. Review a file change and
undo it. Verify that both the file name and the actions remain in the panel
at narrow and wide viewport sizes.

## Migration

Use the reviewed editor archive with the existing turn API. This layout
change requires no data, account, provider or TeX Live changes.

## Rollback

Restore v0.13.2-rinspace.49 from c19cb7ec70d79706287fe5065b3f916384e98fa3
through the protected product rollout. Its editor archive SHA-256 is
47901b354a4cdeaaa05b607d2fc18fa254eae82fe2d010da3f406a3c183d2ab2.
Keep unresolved receipts until their original operations have been checked.
