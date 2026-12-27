# Editor agent regression replay

Use Node.js 22 or later, the dependencies in this checkout, Git with the local
`7db08b589115b700b34f957a4888f0b416355e8a` object, tar and a local Chromium
binary. No remote or installed browser profile is needed. Run from the repository
root with one worker.

```sh
CHROMIUM_BIN=/path/to/chromium GOMAXPROCS=1 node scripts/rinspace/agent-replay/run.mjs
```

The runner extracts only the pinned agent, session, language log parsers,
search and document-edit sources into a temporary directory. Both passes use
the same Cline Embed package from the lockfile. The browser uses the actual
controller and search service against a synthetic document and scripted
model responses. It has a temporary profile and communicates over a local
pipe. Each run reports only counts, flags and event names.

The shared search service is the cancellation control. The isolated service
and actual tool pair should both retain two matches on the candidate. The
released controller loses a correction sent during the third missing-file
request. The candidate should deliver the correction once and continue.
Additional candidate checks run a hundred alternating query pairs, reverse-order reuse, fresh evidence on a new
turn, project-switch cancellation, a batch
of three failed tools followed by a successful read, and a model that only
repeats its last search until the iteration budget runs out.

These checks do not cover live billing, private workspaces, provider quality
or the complete application build.

The selection pass creates a local Milkdown writer and CodeMirror editor. Seven
selections compare source coordinates and selected Markdown in both editors,
including repeated text, a heading, bold text, a surrogate pair before the
selection and ranges spanning several blocks. No editor state is changed by
computing the location.

The recovery pass uses a new Chromium profile and actual IndexedDB through
FileStoreService. It injects a conflict in the third file of a rename, reloads
the page, merges a second Yjs document locally, and undoes the first two edits
separately. It also reverses a delete, move and create, refusing to remove a
file altered after creation. Disk mirroring, quotas and collaboration transport
are local fixtures. It never opens a network connection to another editor.
