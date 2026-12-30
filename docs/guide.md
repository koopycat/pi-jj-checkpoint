# pi-jj-checkpoint guide

[Install and compare your first two checkpoints](../README.md#install)

## Commands

Run these commands in Pi, not in the shell.

| Command | Effect |
| --- | --- |
| `/jj-checkpoint <name>` | Save a named checkpoint, even on an unchanged tree. Repeated saves get distinct IDs. |
| `/jj-diff` | Choose two saved states from this conversation path. The diff goes from the first to the second, independent of the current files. |
| `/jj-restore` | Pick a checkpoint and preview the changes. Only **Yes, restore files** starts a restore. |
| `/jj-new` | Start a new JJ change. Manage descriptions, bookmarks and squashing in JJ. `/jj-start` and `/jj-done` are retired. |

Pickers list checkpoints in conversation order. Each row shows a sequence number, UTC timestamp, label and abbreviated commit ID. Use the number to distinguish repeated names or identical commits. Names are shortened for display. Don’t put secrets in them.

### Automatic checkpoints

Before a prompt, Pi compares the current tree with the most recent baseline, turn or manual checkpoint on the active conversation path. It saves a baseline if there’s no such checkpoint, the workspace differs or the tree has changed. After each turn, a changed tree gets a checkpoint associated with the assistant and tool-result entries. Milestones don’t suppress these records. A read-only turn or a description change alone doesn’t create a turn checkpoint.

`Before prompt` marks a baseline. Turn labels list built-in tool names, `custom tool` or `Files changed`. They don’t attribute edits to a particular tool. Snapshots cover the whole JJ tree, including manual edits, but exclude ignored and untracked files outside it.

### Restoring files

`/jj-restore` keeps the conversation in place. Resume, `/tree`, `/fork` (before the user message) and `/clone` (through the selected entry) can also offer a restore after navigation succeeds. Declining keeps the current files and the **new** conversation position. No UI or no difference in the file trees means no restore prompt.

The preview defaults to **No, keep current files**. Enter on that option or Esc leaves files alone. After confirmation, the extension rechecks the workspace and previewed state, creates a child change and restores the entire saved tree into it. The notification gives the previous commit ID, also reachable as `@-` immediately after restoration.

Preview snapshots can write temporary objects but don’t advance the operation log. The extension rejects workspace mismatches, missing revisions, conflicts and changes detected during confirmation. Avoid concurrent writers: creating a child and restoring its files are separate JJ operations. A failed restore can leave an empty child.

## Milestones

Milestones give selected points a reason as well as a timestamp. They’re enabled by default. Launch Pi with the following setting to disable new milestones and their model guidance without disabling automatic checkpoints, manual saves, existing milestones or restore:

```sh
PI_JJ_CHECKPOINT_SEMANTIC=0 pi
```

- **Before refactor / Before alternative:** Tool guidelines ask the model to save a point before a significant architectural refactor or a different approach. These labels can mark an unchanged tree. To mark a point yourself, run `/jj-checkpoint <name>` and check the list in `/jj-diff`.
- **Implemented:** The model marks a nontrivial implementation after editing. This is a statement of intent, not test status. The tree must differ from the latest checkpoint before the user message or a more recent baseline, manual point or intent milestone. Routine turn and verification records after the message don’t reset the comparison. Changing the label won’t turn an unchanged tree into an implementation.

Identical consecutive milestones on the same path, workspace and tree reuse the existing entry. Ordinary checkpoints on that tree don’t break the sequence. A different milestone or recorded tree change does.

### Passing checks

`Passed: pnpm test` means the observed command exited zero. It doesn’t certify the coverage of the project’s test script. The extension runs no extra checks and makes no model calls.

The exact supported commands are `just check`, `just test`, `pnpm test`, `pnpm lint`, `pnpm typecheck` and `pytest`. Leading, trailing and repeated spaces or tabs are ignored. To qualify:

1. Start Pi at the validated workspace root. The assistant must use Pi’s local built-in `bash` tool as the only tool call in its message.
2. Run the bare command. Flags, paths, wrappers, environment assignments, pipes, redirects, quoting, multiple lines, compound commands, nested calls and user `!` commands don’t qualify. Custom Bash tools, configured shell paths or prefixes, `BASH_ENV` and `ENV` disable observation.
3. Pi must report a structured zero exit code through the tool lifecycle. Text saying a check passed isn’t enough. Blocked, aborted, timed-out, nonzero or ambiguous results don’t qualify.
4. The workspace, revision and tree must match before and after the command. Verification trusts local executables and project recipes. It can’t detect changes reverted between snapshots or changes outside the JJ tree.

## Model access and privacy

Automatic checkpoints need no model tool calls or extra skill. In a validated workspace, the extension also registers three model tools. Checkpoint names and historical patches, including manual edits and old secrets, can reach the model and session exports.

To keep automatic checkpoints and the interactive commands but hide all three checkpoint tools from the model, launch Pi with:

```sh
pi --exclude-tools 'jj_checkpoint_*'
```

This only disables the matching tools. Other enabled tools, such as `bash`, may still read history or change files. The extension itself exposes no restore tool to the model. `--no-tools` disables all tools by default; `--no-builtin-tools` leaves extension tools available.

- `jj_checkpoint_list({offset?, milestonesOnly?})` lists up to 30 entries newest first with UTC timestamps, kinds and short labels. `milestonesOnly: true` filters before applying the offset. IDs are Pi custom-entry IDs, not picker numbers, names or revisions.
- `jj_checkpoint_diff({from, to})` requires two distinct exact IDs. It validates both saved revisions and trees and returns a preview of up to 400 lines or 16 KiB, with control characters sanitized. Truncation is marked. Use `/jj-diff` for more. No temporary patch file is written.
- `jj_checkpoint_save({name, purpose?})` returns the saved or reused ID. Use `purpose: "manual"` for an explicitly requested snapshot, even on an unchanged tree. The explicit-request rule is model guidance, not an approval gate. Omitting `purpose` also saves a manual point and is the only supported form with milestones disabled. Other purposes are `before_refactor`, `before_alternative` and `implemented`. The model cannot set `verified`. Names must be nonblank, single-line, at most 80 Unicode code points and free of control and formatting characters.

List and diff use only V2 entries physically on the active path in the current workspace, even when navigation can associate a later checkpoint with a shared message.

### Stored data

V2 session entries contain the workspace root and name, full commit and Git tree IDs and Pi entry references. V1 operation IDs and feature records are ignored. A milestone uses `kind: "milestone"` and a nested `milestone` field containing either `{purpose, label}` for model intent or `{purpose: "verified", command}` for a passing check. Verification adds no command output or raw invocation arguments to checkpoint metadata. Pi still records ordinary tool calls and results in its transcript.

Session exports include metadata and local paths. They aren’t backups of your files: checkpoints don’t pin commits against JJ garbage collection.

## Troubleshooting

- **No `/jj-` commands:** Check `pi list`, then run `/reload` inside a Git-backed JJ workspace. Check that `/bin/pwd`, `jj` and Git with `--no-lazy-fetch` support are available. The extension never initializes a repository. It stays silent in Git-only, unsupported or broken workspaces.
- **No success message after saving:** `/jj-checkpoint <name>` is silent on success. Open `/jj-diff` to check the list, then press Esc. If a point is missing, check the active conversation branch and workspace.
- **Protected JJ change:** Work on a private, conflict-free tip without bookmarks or descendants. The extension won’t snapshot edits through a protected change if that would move bookmarks or rebase children.
- **No restore preview:** If the selected tree matches the live files, there’s nothing to restore. A missing revision or a different workspace prevents a restore. Don’t rely on a Pi session as long-term revision storage.
- **A check passed but no label appeared:** Review the [passing check requirements](#passing-checks). For example, `pnpm test --filter api` doesn’t qualify.

### Workspace discovery

The loader runs POSIX `/bin/pwd -P` once in Pi’s resource-loader directory. SDK hosts must give the loader and session the same working directory. Discovery walks upward from the canonical directory to the nearest `.jj` or `.git` marker. A real `.jj` directory wins at the same level; a file or symlink named `.jj` blocks fallback. A second JJ workspace need not have `.git`.

Ordinary and Git-only directories run neither `jj` nor `git` during discovery. The loader checks a JJ candidate without snapshotting or merging operation heads and verifies the local Git tree without fetching. Unsupported workspaces get no tools, commands, guidelines or hooks. Reload or restart Pi after initializing, removing or changing workspaces.

## Update or remove

For the GitHub installation, run the appropriate command in your shell, then restart Pi or use `/reload`.

```sh
pi update git:github.com/koopycat/pi-jj-checkpoint
```

To uninstall:

```sh
pi remove git:github.com/koopycat/pi-jj-checkpoint
```

### Use a local checkout

Pass the absolute path to the checkout root, not its `jj-checkpoint/` subdirectory. To try it once from a JJ workspace without changing Pi settings:

```sh
pi -e /path/to/pi-jj-checkpoint
```

To register the local package without copying it:

```sh
pi install /path/to/pi-jj-checkpoint
```

Add `--local` from the target project for a project-only install. Pi loads it after project trust is granted. Remove duplicate registrations from other locations, then restart Pi or run `/reload`. Pi loads `jj-checkpoint/index.ts` directly from the package manifest and supplies all runtime imports. No build or dependency installation is needed for local use.

## Development

From the checkout root, use the pnpm version pinned in [package.json](../package.json):

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
```

The Vitest suite uses Pi’s `SessionManager` and real `jj` and `git` in temporary repositories. Integration tests use Pi’s SDK with a synthetic provider stream to exercise manual saves and real `pnpm test` commands through built-in Bash. Once development dependencies are installed, the tests require no Pi package installation, model credentials or network access.
