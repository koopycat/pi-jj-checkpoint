# pi-jj-checkpoint

A Pi extension that checkpoints the file tree of a Jujutsu (JJ) workspace alongside the active conversation branch. Compare saved trees or restore one without rewinding the conversation.

## Install from a local checkout

Requires Pi (development checks use `@earendil-works/pi-coding-agent` 1.10.0), Node.js 22.19.0 or newer, and a Git-backed JJ workspace. Put `jj` (tested with 0.41) and `git` with `--no-lazy-fetch` support on `PATH`. Start on a private working-copy tip. The extension never initializes a repository.

Pass the absolute path to the checkout root, not to the `jj-checkpoint/` subdirectory:

```sh
pi install /path/to/pi-jj-checkpoint
```

This registers the local package without copying it. To register it only for one project, run the command with `--local` from that project; Pi loads it only after project trust is granted. Restart Pi or run `/reload` in the JJ workspace. If you already load this extension from another location, remove the old declaration to avoid duplicate tools and commands.

To try the package without saving it in Pi settings, run this from the target JJ workspace:

```sh
pi -e /path/to/pi-jj-checkpoint
```

Pi loads `./jj-checkpoint/index.ts` directly from the package manifest and supplies all runtime imports. No build or `pnpm install` is needed to use it in Pi.

## How it works

The small loader uses POSIX `/bin/pwd -P` in Pi's resource-loader directory, not the Node process directory. This incurs one short process per load and leaves the extension inactive where `/bin/pwd` is unavailable. SDK hosts must give the loader and session the same working directory.

Discovery follows the canonical directory upwards and stops at the nearest `.jj` or `.git` marker. A real `.jj` directory wins over `.git` at the same level; a file or symlink named `.jj` blocks fallback. A second JJ workspace need not have `.git`. Ordinary and Git-only directories run neither `jj` nor `git`. The loader checks a JJ candidate without snapshotting or merging operation heads and verifies the local Git tree without fetching. Unsupported or broken workspaces are silently inactive, with no JJ tools, commands, guidelines, or session hooks. Use `/reload` (or restart) after initializing, removing, or changing the workspace; there is no live re-registration.

Before a prompt, Pi records a baseline if the file tree differs from the active branch's last checkpoint. After each turn, a changed tree gets one checkpoint associated with the persisted assistant and tool-result IDs. Read-only turns and description changes don't create checkpoints. A checkpoint covers the whole JJ tree, including manual edits, not ignored or untracked files outside JJ.

- `/jj-checkpoint <name>` saves an explicit named point, even on an unchanged tree.
- `/jj-diff` compares two saved states from the current Pi path, independent of today's working copy.
- `/jj-restore` previews a saved state from that path. Confirm to restore files into a new change. The previous working copy stays reachable as its parent (`@-`); the notification gives its full ID.
- `/jj-new` starts a new JJ change. `/jj-start` and `/jj-done` are retired. Manage descriptions, bookmarks and squashing yourself.

Both pickers list checkpoints in path order, e.g. `2. 06-12 14:35Z  edit + bash  19bc871d23`. The time is the Pi checkpoint entry's UTC timestamp. The number distinguishes repeated names or identical commits. Baseline and turn labels show `Before prompt`, built-in tool names, `custom tool` or `Files changed`; they don't identify which tool changed a file. Semantic labels show the milestone purpose and name or the exact check that passed. Names are shortened for display; don't put secrets in them.

Every restore preview defaults to **No, keep current files**. Enter on the default or Esc leaves files unchanged. Only **Yes, restore files** proceeds, after rechecking the workspace and previewed state.

Resume, `/tree`, `/fork` (before the user message) and `/clone` (through the selected entry) offer a restore only after navigation succeeds and files differ. Declining keeps the current code, not the old conversation position. No UI means no restore. Preview uses non-integrated snapshots; these may write temporary objects but do not advance the operation log. The extension rejects workspace mismatches, missing revisions, conflicts and changes during confirmation. Avoid concurrent writers: creating a child and restoring its files are separate JJ operations; failure can leave a new empty child.

V2 custom entries contain the workspace root and name, full commit and Git tree IDs and Pi entry references. V1 operation IDs and feature records are ignored. Checkpoints do not pin commits against garbage collection. Keep important work in normal JJ history. Session exports include checkpoint metadata and local paths.

## Semantic checkpoints (2.4)

- **Before refactor / before alternative:** Pi's tool guidelines ask the model to save a milestone *before* a significant architectural refactor or trying a different approach, without waiting to be asked. These can mark an unchanged tree.
- **Implemented:** The model marks a coherent, nontrivial implementation after editing. The extension requires a different JJ tree from a known starting point: the latest checkpoint before the current user message, or a more recent baseline, manual point or intent milestone. Routine turn and verification records after the user message don't reset that starting point. The label describes intent, not correctness or test status.
- **Passed: _command_:** A local built-in `bash` tool call must be the only tool call in its assistant message, run from the validated JJ workspace root, and report a structured exit code of zero through Pi's tool lifecycle. Accepted commands are exactly `just check`, `just test`, `pnpm test`, `pnpm lint`, `pnpm typecheck`, and `pytest`, ignoring only leading, trailing, and repeated spaces or tabs. No flags, paths, wrappers, environment assignments, pipes, redirects, quoting, multi-line or compound commands, nested calls, or user `!` commands qualify. Custom Bash tools, configured shell paths/prefixes, and `BASH_ENV`/`ENV` are not observed. Blocked, aborted, timed-out, nonzero, or missing/ambiguous results don't qualify; neither does text that says checks passed.

Verification snapshots the JJ working copy before execution and checks the same workspace, revision and tree after execution. It does not detect changes reverted between snapshots or changes outside the JJ tree, and trusts the local executables and project recipes: `Passed: pnpm lint` means that command exited zero, not that any other check passed or that the recipe covered everything. The extension runs no extra checks and makes no model calls. It adds no command output or raw invocation arguments to checkpoint metadata; Pi itself still records normal tool calls and results in its transcript.

V2 semantic entries use `kind: "milestone"` with `milestone: {purpose: "before_refactor" | "before_alternative" | "implemented", label: string}` or `milestone: {purpose: "verified", command: <one of the six commands above>}`. Baseline, turn and manual entries are unchanged. Identical consecutive milestones on the same active path, workspace and tree reuse the existing entry; intervening ordinary checkpoints on the same tree don't break the sequence. A different milestone or a recorded tree change does. Repeated explicit manual saves still create distinct IDs.

Set `PI_JJ_CHECKPOINT_SEMANTIC=0` when launching Pi to disable new semantic milestones and remove their model guidance. No project files or settings changes are needed. Baseline, turn and manual checkpoints, existing milestones, and restore remain available.

## Model tools

Only in a validated JJ workspace does Pi register the three native tools, before session startup. A plain `--tools read,jj_checkpoint_list` allowlist or `--exclude-tools jj_checkpoint_save` controls model access. `--no-tools` disables all model tools; `--no-builtin-tools` leaves these extension tools available. Automatic checkpoints need no routine tool calls or extra skill.

- `jj_checkpoint_list({offset?: number, milestonesOnly?: boolean})` returns up to 30 entries newest first, with UTC timestamps, kinds and short picker labels. `milestonesOnly: true` filters out baseline, turn and manual checkpoints before applying `offset`. IDs are Pi custom-entry IDs, not row numbers, names or revisions.
- `jj_checkpoint_diff({from, to})` takes two distinct exact IDs. Both tools use only V2 records physically on the active path in the current workspace, even where navigation can associate a later checkpoint with a shared message. Diff validates both saved revisions and trees, never compares against live files, and returns a preview (400 lines or 16 KiB, controls sanitized). Truncation is marked; use the UI `/jj-diff` for more. No temporary patch file is written.
- `jj_checkpoint_save({name, purpose?: "manual" | "before_refactor" | "before_alternative" | "implemented"})` returns the saved or reused checkpoint ID. Use `purpose: "manual"` for an explicitly requested snapshot, even on an unchanged tree (a model guideline, not an approval gate). Omitting `purpose` still saves a manual checkpoint and is the only supported form when semantic checkpoints are disabled. `implemented` still requires a changed tree; renaming the milestone cannot satisfy that requirement. There is no model-callable `verified` purpose. Names must be nonblank, single-line, at most 80 Unicode code points and free of control and formatting characters.

Checkpoint names and patch contents (including historical secrets and manual edits) can reach the model and session exports. Disable the relevant tools for sensitive workspaces. There is no model restore tool or shell fallback. Only the user should run `/jj-restore`; it replaces the whole tracked tree, not selected files, without rewinding the conversation.

## Development

From the checkout root, use the pnpm version pinned in `package.json`:

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
```

`pnpm test` runs the Vitest suite with Pi's `SessionManager` and real `jj` and `git` in temporary repositories. The verification integration test uses Pi's SDK, a synthetic provider stream, and real `pnpm test` commands through built-in Bash. No Pi package installation, model credentials, or network access are needed after installing the dev dependencies.
