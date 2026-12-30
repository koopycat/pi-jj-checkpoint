# pi-jj-checkpoint

`pi-jj-checkpoint` saves Jujutsu (JJ) snapshots as you work in Pi. Each branch of the conversation has its own checkpoint history, so you can restore an earlier version of the code without rewinding the chat.

Suppose you raised a timeout from 5 to 30 and the problem got worse. Even if you've edited the file since then, you can still see the original change. Run `/jj-diff` in Pi and pick the checkpoints just before and after the edit.

![Pi's Diff to menu with Longer timeout selected below Before tuning](docs/compare-checkpoints.png)

```diff
--- a/service.toml
+++ b/service.toml
@@ -1,1 +1,1 @@
-timeout = 5
+timeout = 30
```

To go back, run `/jj-restore` and select **Before tuning**. Check the preview first: restoring affects **all tracked files**, not just `service.toml`. If you confirm, Pi restores the snapshot into a new JJ change. Your previous work stays in the parent (`@-`), and the discussion about the timeout stays in the chat.

## Install

You need Pi, Node.js 22.19 or later, and a Git-backed JJ workspace. Both `jj` and `git` must be on your `PATH`, and Git must support `--no-lazy-fetch`. The extension uses `/bin/pwd` to find the workspace. The example below was tested with Pi 1.10.0, JJ 0.41 and Git 2.54.

```sh
pi install git:github.com/koopycat/pi-jj-checkpoint
```

In an existing JJ workspace, start `pi` on a private, conflict-free working-copy tip. Use `/reload` if Pi is already running. The extension stays inactive in Git-only repositories.

## Compare your first two checkpoints

You can try the timeout example without a model login or an existing project. Run this in your shell to create a temporary workspace and print the path to `service.toml`:

```sh
cd "$(mktemp -d)" && jj git init demo && cd demo &&
  printf 'timeout = 5\n' > service.toml && echo "$PWD/service.toml"
```

1. Open the file in your editor. In the terminal where you ran the command, start `pi`.
2. In Pi, run `/jj-checkpoint Before tuning`. Pi doesn't show a confirmation when the save succeeds.
3. Leave Pi open. In your editor, change `timeout = 5` to `timeout = 30` and save the file.
4. Back in Pi, run `/jj-checkpoint Longer timeout`, then `/jj-diff`.
5. Choose **Before tuning** under **Diff from** and **Longer timeout** under **Diff to**. You'll see the patch above. The file still contains `timeout = 30`.

[Missing commands or checkpoints?](docs/guide.md#troubleshooting)

## Automatic checkpoints

You don't have to name every checkpoint. Pi saves a baseline before a prompt when needed and takes a snapshot after each turn that changes the tracked files. You can use `/jj-diff` to compare two turns, including any edits you made in your editor.

A `Passed: pnpm test` label tells you which version passed that check. The assistant must run `pnpm test` by itself through Pi's built-in Bash tool. The command must succeed and leave the revision and file tree unchanged. The extension never starts a test run itself. [Which checks qualify?](docs/guide.md#passing-checks)

When you switch branches with `/tree`, Pi may ask whether to restore the files from that branch. The default, **No, keep current files**, lets you move through the conversation without changing your code.

## When to use JJ directly

If you remember where in the conversation the code worked, pick that checkpoint. If you only want `service.toml` back, use JJ directly. Keep important work in JJ history: a checkpoint points to a local revision but doesn't protect it from garbage collection.

Pi stores checkpoint metadata, including local paths, in the session. The model can use the extension's tools to list checkpoint names and read old diffs, which may contain sensitive edits. The extension doesn't give the model a restore tool. [Review tool access and privacy](docs/guide.md#model-access-and-privacy).

[Commands and restore behavior](docs/guide.md#commands) · [Configuration](docs/guide.md#milestones) · [Update or remove](docs/guide.md#update-or-remove) · [Development](docs/guide.md#development)
