# pi-jj-checkpoint

**Restore the code without rewinding the chat.** This extension saves Jujutsu (JJ) snapshots alongside each branch of your Pi conversation.

A longer timeout made things worse. Run `/jj-diff` in Pi and pick the checkpoints before and after the edit. You’ll see what changed, even if you’ve edited the file again since then.

![Pi’s “Diff to” menu showing two checkpoints: “Before tuning” and the selected “Longer timeout”](docs/compare-checkpoints.png)

```diff
--- a/service.toml
+++ b/service.toml
@@ -1,1 +1,1 @@
-timeout = 5
+timeout = 30
```

Run `/jj-restore` and select **Before tuning** to preview the affected files. If you confirm, Pi restores the **whole tracked tree** into a new JJ change. The files you had just before restoring stay in the parent (`@-`), and the chat still explains why you tried a longer timeout.

## Install

You need Pi, Node.js 22.19+ and Jujutsu with a Git backend. Put `jj` and `git` (with `--no-lazy-fetch` support) on `PATH`. The extension uses `/bin/pwd` to locate the workspace. Tested with Pi 1.10.0, JJ 0.41 and Git 2.54.

```sh
pi install git:github.com/koopycat/pi-jj-checkpoint
```

In an existing JJ workspace, start `pi` on a private, conflict-free working-copy tip or run `/reload` in an open session. The extension stays inactive in Git-only repositories.

## Compare your first two checkpoints

Try the example in a temporary workspace without a model login or an existing project. In your shell, create the demo and print the file path:

```sh
cd "$(mktemp -d)" && jj git init demo && cd demo &&
  printf 'timeout = 5\n' > service.toml && echo "$PWD/service.toml"
```

1. Open the printed path in your editor. Start `pi` in the same terminal.
2. Run `/jj-checkpoint Before tuning` in Pi. The save is silent. Leave Pi open while you change `timeout = 5` to `timeout = 30` in your editor and save the file.
3. In Pi, run `/jj-checkpoint Longer timeout`, then `/jj-diff`.
4. Choose **Before tuning** under **Diff from** and **Longer timeout** under **Diff to**. You should see the patch above. The file still contains `timeout = 30`.

[Missing commands or checkpoints?](docs/guide.md#troubleshooting)

## What you get during a session

- **Compare turns you didn’t name.** Pi records a baseline before a prompt and a checkpoint after a turn when the tracked files change. Use `/jj-diff` to see what happened between two turns, including edits you made yourself.
- **Find a tested version.** Look for `Passed: pnpm test` when the assistant runs `pnpm test` on its own through Pi’s built-in Bash tool. The command must exit successfully without changing the revision or tree. The extension never runs tests on its own. [Which checks qualify?](docs/guide.md#passing-checks)
- **Try another approach.** When you navigate with `/tree`, Pi can offer to restore the files from that conversation branch. Choose **No, keep current files** (the default) to switch conversations without changing the code.

## When to use JJ directly

Use the extension when you remember *where in the conversation* the code worked. Use JJ directly to restore a single file or preserve work long term. Checkpoints refer to local revisions and **don’t protect them from garbage collection**.

Pi stores checkpoint metadata, including local paths, in the session. Model tools can list checkpoint names and read historical diffs, including sensitive edits. The extension provides no model tool for restoring files. [Review tool access and privacy](docs/guide.md#model-access-and-privacy).

[Commands and restore behavior](docs/guide.md#commands) · [Configuration](docs/guide.md#milestones) · [Update or remove](docs/guide.md#update-or-remove) · [Development](docs/guide.md#development)
