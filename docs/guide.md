# pi-jj-checkpoint guide

[Install the extension](../README.md#install) · [See an automatic checkpoint](../README.md#see-your-first-automatic-checkpoint)

## Compare your first two checkpoints

This manual demo works without a model login or an existing project. It uses a temporary workspace so you can try a restore without touching your own files. The example was tested with Pi 1.10.0, JJ 0.41 and Git 2.54.

After installing the extension, run this in your shell to create a file and print its path:

```sh
cd "$(mktemp -d)" && jj git init demo && cd demo &&
  printf 'timeout = 5\n' > service.toml && echo "$PWD/service.toml"
```

1. Open the file in your editor. In the terminal where you ran the command, start `pi`.
2. In Pi, run `/jj-checkpoint Before tuning`. Pi doesn't show a confirmation when the save succeeds.
3. Leave Pi open. In your editor, change `timeout = 5` to `timeout = 30` and save the file.
4. In Pi, run `/jj-checkpoint Longer timeout`, then `/jj-diff`.
5. Choose **Before tuning** under **Diff from** and **Longer timeout** under **Diff to**.

![Pi's Diff to menu with Longer timeout selected below Before tuning](compare-checkpoints.png)

The patch shows the change between the two checkpoints. The file still contains `timeout = 30`.

```diff
--- a/service.toml
+++ b/service.toml
@@ -1,1 +1,1 @@
-timeout = 5
+timeout = 30
```

To try a restore in this demo, run `/jj-restore` and select **Before tuning**. Check that the preview lists only `service.toml`. If you choose **Yes, restore files**, the file on disk should contain `timeout = 5` again. The parent change (`@-`) still holds the version with `timeout = 30`. See [Restoring files](#restoring-files) for what happens in a larger workspace.

## Commands

Run these commands in Pi, not in your shell.

| Command | What it does |
| --- | --- |
| `/jj-checkpoint <name>` | Saves a named checkpoint. Each save gets its own ID, even if the files haven't changed. |
| `/jj-diff` | Compares two checkpoints on the current conversation path, in the order you pick them. Changes you've made since then don't affect the diff. |
| `/jj-restore` | Shows which files would change. Pi only restores them if you choose **Yes, restore files**. |
| `/jj-new` | Starts a new JJ change. Use JJ for descriptions, bookmarks and squashing. Pi no longer supports `/jj-start` or `/jj-done`. |

Both `/jj-diff` and `/jj-restore` list checkpoints in conversation order. Each row shows a number, a UTC timestamp, a label and a short commit ID. If two rows have the same name or commit ID, use the row number to tell them apart. Pi shortens long names for display. Keep secrets out of checkpoint names.

### Automatic checkpoints

Before each prompt, Pi looks up the last baseline, turn or manual checkpoint on the current conversation path. It saves a baseline if it can't find one, if you've switched workspaces or if the file tree has changed. If the tree changes during a turn, Pi links a new checkpoint to the assistant message and tool results. Milestones don't replace these checkpoints. Reading files or changing only a JJ description won't trigger a turn checkpoint.

In the list, `Before prompt` means a baseline. A turn label shows the names of built-in tools, `custom tool` or `Files changed`. A label like `edit + bash` tells you which tools ran, not which one changed a file. Each snapshot covers the whole JJ tree, including your own edits. Files outside that tree, such as ignored or untracked files, aren't part of the snapshot.

### Restoring files

`/jj-restore` leaves you where you are in the conversation. Pi can also offer to restore files after you resume a session or navigate with `/tree`, `/fork` or `/clone`. A fork starts just before the user message. A clone includes the selected entry. If you decline the restore, you stay at the new conversation position and keep your current files. Pi skips the prompt if the trees already match or there's no interactive UI.

The default is **No, keep current files**. Press Enter on that option or Esc to cancel. If you choose **Yes, restore files**, the extension checks that the workspace and files still match the preview. It then creates a child change and restores the entire saved tree into it. Pi shows the previous commit ID in a notification. Immediately after the restore, `@-` also points to that commit.

A preview may write temporary objects, but it doesn't advance the JJ operation log. The extension stops if it finds a workspace mismatch, a missing revision, a conflict or a change while you review the preview. Avoid editing files during a restore. JJ creates the child and restores the files in separate operations, so a failed restore can leave an empty child.

## Milestones

A milestone labels a checkpoint with the reason for saving it. Pi enables milestones by default. To stop creating them and remove the instructions Pi gives the model about them, start Pi with:

```sh
PI_JJ_CHECKPOINT_SEMANTIC=0 pi
```

You can still see existing milestones, save checkpoints manually and restore files. Automatic checkpoints continue as usual.

Pi asks the model to save a **Before refactor** checkpoint before a major refactor or a **Before alternative** checkpoint before trying a different approach. Both work even if the files haven't changed. To mark a point yourself, run `/jj-checkpoint <name>` and look for it in `/jj-diff`.

**Implemented** means the model marked a substantial edit as complete. It says nothing about whether tests passed. The comparison starts at the last checkpoint before your message. A newer baseline, manual checkpoint or model-saved milestone takes its place. Turn checkpoints and passing checks after your message don't reset the comparison. If the trees match, changing the label won't make the save succeed.

If you repeat the same milestone on the same conversation path, workspace and tree, Pi reuses the previous entry. Ordinary checkpoints in between don't matter unless the tree changed. A different milestone or a recorded change to the tree starts a new sequence.

### Passing checks

`Passed: pnpm test` means `pnpm test` exited with code 0. What that tells you about the code depends on what the project's test script actually runs. The extension doesn't run extra checks or call a model.

Pi recognizes six commands: `just check`, `just test`, `pnpm test`, `pnpm lint`, `pnpm typecheck` and `pytest`. It ignores leading, trailing and repeated spaces or tabs. For Pi to save a `Passed` milestone, all of the following must hold:

1. Start Pi at the root of the JJ workspace. The assistant must run the command through Pi's local built-in `bash` tool, with no other tool calls in that message.
2. The command must stand alone. Flags, paths, wrappers, environment assignments, pipes, redirects, quoting, multiple lines, compound commands, nested calls and user `!` commands don't qualify. If you use a custom Bash tool, configure a shell path or prefix, or set `BASH_ENV` or `ENV`, the command can still run, but the extension won't record a milestone.
3. Pi must report exit code 0 in the structured tool result. A line of output saying the tests passed isn't enough. Pi won't save a milestone if the command fails, times out, gets blocked or stops early, or if the result is missing or ambiguous.
4. The workspace, revision and file tree must match before and after the command. The extension trusts local executables and project scripts. It can't detect changes outside the JJ tree or edits you undo between snapshots.

## Model access and privacy

Pi saves automatic checkpoints without asking the model to call a tool or load a skill. In a valid workspace, the extension also gives the model three tools. Their results can expose checkpoint names and old patches to the model and in session exports. That includes manual edits and secrets you've since removed.

To hide all three tools from the model while keeping automatic checkpoints and interactive commands, start Pi with:

```sh
pi --exclude-tools 'jj_checkpoint_*'
```

This flag only affects tools whose names match the pattern. The extension doesn't give the model a restore tool, but other tools such as `bash` may still read history or change files. `--no-tools` disables all tools by default. `--no-builtin-tools` leaves extension tools available.

### Model tools

`jj_checkpoint_list({offset?, milestonesOnly?})` returns up to 30 entries, newest first. Each entry has a UTC timestamp, a checkpoint kind and a short label. With `milestonesOnly: true`, Pi filters the list before applying the offset. Use the Pi entry ID from the result, not a row number, name or revision.

`jj_checkpoint_diff({from, to})` takes two distinct entry IDs. It checks both saved revisions and trees, then returns up to 400 lines or 16 KiB of the patch, whichever comes first. The tool sanitizes control characters and tells you if it cut the preview short. Use `/jj-diff` to see more. Neither command writes a temporary patch file.

`jj_checkpoint_save({name, purpose?})` returns the ID of the new or existing checkpoint. For a snapshot you explicitly request, the model should use `purpose: "manual"`. This works even if the files haven't changed. Pi gives the model that instruction but doesn't ask you to approve each save. Omitting `purpose` also saves a manual checkpoint and is the only supported form when milestones are off. Other valid purposes are `before_refactor`, `before_alternative` and `implemented`. The model can't set `verified`. Choose a nonblank, single-line name of at most 80 Unicode code points, without control or formatting characters.

The list and diff tools only use V2 entries on the current conversation path and in the current workspace. When you navigate in Pi, you may also see a later checkpoint linked to a message that two branches share.

### Stored data

Each V2 session entry records the workspace root and name, the full commit and Git tree IDs, and references to Pi entries. The extension ignores V1 operation IDs and feature records. Milestones have `kind: "milestone"` and a nested `milestone` field. That field holds `{purpose, label}` for a milestone the model saves or `{purpose: "verified", command}` for a passing check. The extension keeps command output and raw arguments out of checkpoint metadata. Pi still records tool calls and results in the transcript.

Session exports include checkpoint metadata and local paths. Don't rely on an export as a backup of your files. JJ can still garbage-collect the commits that checkpoints refer to.

## Troubleshooting

### The `/jj-` commands are missing

Run `pi list` in your shell to check the installation. Make sure `/bin/pwd`, `jj` and a version of Git that supports `--no-lazy-fetch` are available. Then run `/reload` in Pi inside a Git-backed JJ workspace. The extension never initializes a repository. It stays inactive without a warning in Git-only repositories and in broken or unsupported workspaces.

### Pi didn't confirm the save

`/jj-checkpoint <name>` doesn't print a success message. Open `/jj-diff` to check the list, then press Esc. If the checkpoint is missing, check that you're on the right conversation branch and in the right workspace.

### Pi reports a protected JJ change

Use a private, conflict-free working-copy tip with no bookmarks or descendants. The extension won't snapshot edits to a protected change if that would move bookmarks or rebase children.

### There's no restore preview

If the saved tree matches your current files, there's nothing to restore. The extension also refuses to restore a checkpoint from another workspace or one whose revision is missing. Keep important revisions in JJ history rather than relying on a Pi session.

### A check passed but has no label

Check the exact command the assistant ran. For example, `pnpm test` can qualify, but `pnpm test --filter api` can't. See [Passing checks](#passing-checks) for the other requirements.

### Workspace discovery

The loader runs POSIX `/bin/pwd -P` once in Pi's resource-loader directory. If you use the SDK, give the loader and the session the same working directory. Starting at the resolved path, the loader walks up to the nearest `.jj` or `.git` marker. If it finds both at the same level, it prefers a real `.jj` directory. A file or symlink named `.jj` stops the search. A second JJ workspace doesn't need its own `.git` directory.

In ordinary directories and Git-only repositories, the loader runs neither `jj` nor `git`. When it finds a possible JJ workspace, it checks the workspace without taking a snapshot or merging operation heads. It verifies the local Git tree without fetching. If the checks fail, Pi registers no tools, commands, guidelines or hooks for this extension. Reload or restart Pi after you initialize, remove or change workspaces.

## Update or remove

If you installed the extension from GitHub, run this in your shell to update it:

```sh
pi update git:github.com/koopycat/pi-jj-checkpoint
```

To uninstall it instead:

```sh
pi remove git:github.com/koopycat/pi-jj-checkpoint
```

After either command, restart Pi or run `/reload`.

### Use a local checkout

Use the absolute path to the checkout root, not the `jj-checkpoint/` subdirectory. To try the extension once without changing your Pi settings, run this from a JJ workspace:

```sh
pi -e /path/to/pi-jj-checkpoint
```

To register the checkout with Pi without copying it:

```sh
pi install /path/to/pi-jj-checkpoint
```

For a project-only install, add `--local` and run the command from that project. Pi loads the extension once you trust the project. Remove any duplicate registrations, then restart Pi or run `/reload`. Pi reads the package manifest and loads `jj-checkpoint/index.ts` directly. It supplies the runtime imports, so you can use the checkout without building it or installing dependencies.

## Development

Run these commands from the checkout root with the pnpm version pinned in [package.json](../package.json):

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
```

The Vitest suite uses Pi's `SessionManager` and runs `jj` and `git` in temporary repositories. The integration tests simulate the model's responses but use Pi's SDK to save manual checkpoints and run `pnpm test` through the built-in Bash tool. Once you've installed the development dependencies, you can run the tests offline without installing the extension in Pi or supplying model credentials.
