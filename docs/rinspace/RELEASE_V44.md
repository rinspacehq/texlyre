# v0.13.2-rinspace.44 release scope

Rinspace project cards show up to two lines of the saved Publish excerpt.
Hovering over the preview or a recent project shows the full excerpt.
Cards omit empty and unavailable excerpts and keep the repository identifier
in the metadata row. Grid and list views fit narrow panels. Ordinary Git
repositories retain their own descriptions.

The visual Markdown editor uses the theme’s text color for the insertion
caret and the editor background for the writing surface. The caret stays
steady when the operating system requests reduced motion.

## Browser verification

Open a private Markdown draft and switch between source and visual views.
In light and dark themes, click in a paragraph, type Chinese text, press
Left and start a new line. Check that the visual caret has a visible
two-pixel border aligned with the insertion point, including on blank lines.
Select a range to verify the caret disappears. Repeat on a narrow screen.

## Migration

The editor uses the existing project catalog and its access checks.
No additional requests or changes to the database, repositories, browser
storage, Markdown writer or TeX Live runtime are required.

## Rollback

Restore v0.13.2-rinspace.43 through the protected product rollout using
its fixed consumer lock. The source is
9e1bb4c4795912fa76b297027fb98f5a93533620 and the archive SHA-256 is
bec9feea226b09ee05b12a32423393af5ddb9786fef78e7d7cdc8cef5fcd549f.
Existing excerpts, project metadata and Git history remain unchanged.
