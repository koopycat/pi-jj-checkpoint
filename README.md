# pi-jj-checkpoint

**Restore the version that passed your tests without rewinding the chat.**

This Pi extension automatically saves a Jujutsu (JJ) checkpoint after each turn that changes tracked files. When the assistant runs a [supported check](docs/guide.md#passing-checks) and it passes, Pi can mark the exact revision in that conversation branch.

In this demo, all three tests passed after a refactor. The next edit stopped admins from editing other users' documents. Pi recorded both edits and the passing test run automatically.

![Pi's /jj-diff picker with Passed: pnpm test selected between two edits. The passing check and the first edit share the same revision.](docs/passing-checkpoint.png)

In `/jj-diff`, compare rows **3** and **4** to see what changed. To get the tested version back, open `/jj-restore` and pick **Passed: pnpm test**. Review the affected files before you confirm.

Pi restores the **whole tracked tree** into a new JJ change. Your previous work stays in its parent (`@-`), and you can keep talking to Pi about the failing test.

## Install

You need Pi, Node.js 22.19 or later, and a Git-backed JJ workspace. Put `jj` and `git` (with `--no-lazy-fetch` support) on `PATH`. The extension uses `/bin/pwd` to locate the workspace.

```sh
pi install git:github.com/koopycat/pi-jj-checkpoint
```

Start `pi` at the workspace root on a private, conflict-free tip, or run `/reload` in an open session. The extension stays inactive in Git-only repositories.

## See your first automatic checkpoint

Ask Pi to make a small edit in a project you can experiment with. For example:

> Rename a local variable for clarity in one file. Leave the behavior unchanged and tell me what you renamed.

Once Pi has edited the file, run `/jj-diff`. In a fresh session, choose **Before prompt** and then the turn that made the edit. You'll see the patch without changing any files.

[Try the manual demo without a model login](docs/guide.md#compare-your-first-two-checkpoints) · [Troubleshooting](docs/guide.md#troubleshooting)

## Why not just use JJ?

JJ already knows how to compare and restore revisions. The extension helps when you remember *which conversation or test run* you want, but not the revision ID.

| What you remember | Where to look in Pi |
| --- | --- |
| The turn before the refactor | `/jj-diff` lists checkpoints on the current conversation path. |
| The last time the tests passed | Look for a `Passed:` label in `/jj-restore`. Only [qualifying runs](docs/guide.md#passing-checks) get a label. |
| An approach you tried on another branch | Switch conversation branches with `/tree`. If the files differ, Pi can offer to restore them. |

Use JJ directly to restore a single file or keep important work long term. Checkpoints refer to local revisions and don't protect them from garbage collection.

## What changes in my workspace?

Automatic checkpoints snapshot your working copy, including manual edits. They don't create a new JJ change for every turn. The extension refuses to snapshot edits that would move bookmarks or rebase descendants.

Restore defaults to **No, keep current files**. The extension never starts tests or makes model calls on its own. It gives the model tools to read checkpoint names and historical diffs, but no restore tool. [How to disable those tools](docs/guide.md#model-access-and-privacy).

[Commands](docs/guide.md#commands) · [Milestones](docs/guide.md#milestones) · [Update or remove](docs/guide.md#update-or-remove) · [Development](docs/guide.md#development)
