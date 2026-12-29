# jj-checkpoint V2

Use a Git-backed JJ workspace with `git` and `jj` on PATH (tested with JJ 0.41). Start on a private working-copy tip. The extension never initializes a repository.

Before a prompt, Pi records a baseline if the file tree differs from the active branch's last checkpoint. After each turn, a changed tree gets one checkpoint associated with the persisted assistant and tool-result IDs. Read-only turns and description changes don't create checkpoints. A checkpoint covers the whole JJ tree, including manual edits, not ignored or untracked files outside JJ.

- `/jj-checkpoint <name>` saves an explicit named point, even on an unchanged tree.
- `/jj-diff` compares two saved states from the current Pi path, independent of today's working copy.
- `/jj-restore` previews a saved state from that path. Confirm to restore files into a new change. The previous working copy stays reachable as its parent (`@-`); the notification gives its full ID.
- `/jj-new` starts a new JJ change. `/jj-start` and `/jj-done` are retired. Manage descriptions, bookmarks and squashing yourself.

Resume, `/tree`, `/fork` (before the user message) and `/clone` (through the selected entry) offer a restore only after navigation succeeds and files differ. Declining keeps the current code, not the old conversation position. No UI means no restore. Preview uses non-integrated snapshots; these may write temporary objects but do not advance the operation log. The extension rejects workspace mismatches, missing revisions, conflicts and changes during confirmation. Avoid concurrent writers: creating a child and restoring its files are separate JJ operations; failure can leave a new empty child.

V2 custom entries contain the workspace root and name, full commit and Git tree IDs and Pi entry references. V1 operation IDs and feature records are ignored. Checkpoints do not pin commits against garbage collection. Keep important work in normal JJ history. Session exports include checkpoint metadata and local paths.

Run `pnpm test --run jj-checkpoint` for temporary JJ repository and Pi SessionManager tests.
