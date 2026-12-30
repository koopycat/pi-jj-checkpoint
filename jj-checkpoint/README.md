# jj-checkpoint V2.2

Use a Git-backed JJ workspace with `git` and `jj` on PATH (tested with JJ 0.41). Start on a private working-copy tip. The extension never initializes a repository.

Before a prompt, Pi records a baseline if the file tree differs from the active branch's last checkpoint. After each turn, a changed tree gets one checkpoint associated with the persisted assistant and tool-result IDs. Read-only turns and description changes don't create checkpoints. A checkpoint covers the whole JJ tree, including manual edits, not ignored or untracked files outside JJ.

- `/jj-checkpoint <name>` saves an explicit named point, even on an unchanged tree.
- `/jj-diff` compares two saved states from the current Pi path, independent of today's working copy.
- `/jj-restore` previews a saved state from that path. Confirm to restore files into a new change. The previous working copy stays reachable as its parent (`@-`); the notification gives its full ID.
- `/jj-new` starts a new JJ change. `/jj-start` and `/jj-done` are retired. Manage descriptions, bookmarks and squashing yourself.

Both pickers list checkpoints in path order, e.g. `2. 06-12 14:35Z  edit + bash  19bc871d23`. The time is the Pi checkpoint entry's UTC timestamp. The number distinguishes repeated names or identical commits. Automatic labels show `Before prompt`, built-in tool names, `custom tool` or `Files changed` when results are unavailable. These describe the turn, not which tool changed a file. Labels use existing V2 session metadata without migration, model calls, shell commands, prompt text, tool arguments or output. Manual names are displayed on one line and shortened; don't put secrets in them.

Every restore preview defaults to **No, keep current files**. Enter on the default or Esc leaves files unchanged. Only **Yes, restore files** proceeds, after rechecking the workspace and previewed state.

Resume, `/tree`, `/fork` (before the user message) and `/clone` (through the selected entry) offer a restore only after navigation succeeds and files differ. Declining keeps the current code, not the old conversation position. No UI means no restore. Preview uses non-integrated snapshots; these may write temporary objects but do not advance the operation log. The extension rejects workspace mismatches, missing revisions, conflicts and changes during confirmation. Avoid concurrent writers: creating a child and restoring its files are separate JJ operations; failure can leave a new empty child.

V2 custom entries contain the workspace root and name, full commit and Git tree IDs and Pi entry references. V1 operation IDs and feature records are ignored. Checkpoints do not pin commits against garbage collection. Keep important work in normal JJ history. Session exports include checkpoint metadata and local paths.

## Model tools

Pi registers three native tools before session startup so normal tool selection applies. Outside a detected JJ workspace the extension removes only its own tools from the active set. After initializing JJ, restart Pi. Automatic checkpoints need no routine tool calls or extra skill.

- `jj_checkpoint_list({offset?: number})` returns up to 30 entries newest first, with UTC timestamps, kinds and short picker labels. IDs are Pi custom-entry IDs, not row numbers, names or revisions. Repeated names and unchanged trees still get distinct IDs.
- `jj_checkpoint_diff({from, to})` takes two distinct exact IDs. Both tools use only V2 records physically on the active path in the current workspace, even where navigation can associate a later checkpoint with a shared message. Diff validates both saved revisions and trees, never compares against live files, and returns a preview (400 lines or 16 KiB, controls sanitized). Truncation is marked; use the UI `/jj-diff` for more. No temporary patch file is written.
- `jj_checkpoint_save({name})` saves a manual point and verifies the new session entry before returning its ID. Names must be nonblank, single-line, at most 80 Unicode code points and free of control and formatting characters. Explicit user request is a model guideline, not an interactive approval gate.

Manual names and patch contents (including historical secrets and manual edits) can reach the model and session exports. Disable the relevant tools for sensitive workspaces. There is no model restore tool or shell fallback. Only the user should run `/jj-restore`; it replaces the whole tracked tree, not selected files, without rewinding the conversation.

Run `pnpm test --run jj-checkpoint` for temporary JJ repository and Pi SessionManager tests.
