import {
	candidateWorkspace,
	fullId,
	gitTreeArgs,
	readOnlyJj,
	sameCandidate,
	selectWorkspace,
	workspaceList,
} from "./workspace.js";

import type { Snapshot } from "./types.js";
import type { Workspace } from "./workspace.js";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

function revision(id: string) {
	if (!fullId(id)) throw new Error("Invalid commit ID");
	return `commit_id(${id})`;
}

// Snapshotting a non-tip working copy can rebase descendants or move bookmarks.
const safeTip = "@ ~ (bookmarks() | parents(all()) | immutable() | conflicts())";
const read = "--ignore-working-copy";
const preview = "--no-integrate-operation";

export class Jj {
	constructor(
		private readonly pi: ExtensionAPI,
		private readonly expected: Workspace,
		private readonly cwd: string,
		private readonly signal?: AbortSignal,
	) {}

	async assertLocation() {
		this.signal?.throwIfAborted();
		if (!sameCandidate(this.expected, await candidateWorkspace(this.cwd))) {
			throw new Error("JJ workspace or session directory changed; reload Pi");
		}
		this.signal?.throwIfAborted();
	}

	private async run(command: string, args: string[]) {
		await this.assertLocation();
		const result = await this.pi.exec(command, args, {
			cwd: this.expected.root,
			timeout: 30000,
			signal: this.signal,
		});
		this.signal?.throwIfAborted();
		if (result.code !== 0 || result.killed || ("truncated" in result && result.truncated)) {
			throw new Error(`${command} (${result.code}): ${result.stderr.trim() || "command failed"}`);
		}
		return result.stdout.replace(/\n$/, "");
	}

	private jjArgs(args: string[]) {
		return ["--color=never", "--no-pager", "-R", this.expected.root, ...args];
	}

	private jj(...args: string[]) {
		return this.run("jj", this.jjArgs(args));
	}

	async workspace() {
		const output = await this.jj(...readOnlyJj, ...workspaceList);
		const state = await selectWorkspace(output, this.expected.root);
		if (state?.workspace !== this.expected.workspace) throw new Error("Wrong or ambiguous JJ workspace");
		return state;
	}

	private async tree(commitId: string) {
		const dir = await this.jj(...readOnlyJj, "git", "root");
		const id = await this.run("git", gitTreeArgs(dir, commitId));
		if (!fullId(id)) throw new Error("Invalid Git tree ID");
		return id;
	}

	private log(mode: string, rev: string) {
		const flags = mode === read ? readOnlyJj : mode ? [mode] : [];
		return this.jj(...flags, "log", "--no-graph", "-r", rev, "-T", "if(!conflict, commit_id)");
	}

	async snapshot(dry = false): Promise<Snapshot> {
		const state = await this.workspace();
		const safe = (await this.log(read, safeTip)) === state.commitId;
		const commitId = await this.log(dry || !safe ? preview : "", "@");
		if (!fullId(commitId)) throw new Error("Missing or conflicted working copy");
		if (!safe && commitId !== state.commitId)
			throw new Error("Protected JJ change; use a private working-copy tip");
		return { ...state, commitId, treeId: await this.tree(commitId) };
	}

	async validate(point: Snapshot) {
		const state = await this.workspace();
		if (point.workspace !== state.workspace || point.root !== state.root) throw new Error("Wrong JJ workspace");
		if (
			(await this.log(read, revision(point.commitId))) !== point.commitId ||
			(await this.tree(point.commitId)) !== point.treeId
		) {
			throw new Error(`Missing or mismatched revision ${point.commitId}`);
		}
	}

	private async diffArgs(from: Snapshot, to: Snapshot) {
		await this.validate(from);
		await this.validate(to);
		return [...readOnlyJj, "diff", "--git", "--from", revision(from.commitId), "--to", revision(to.commitId)];
	}

	async diff(from: Snapshot, to: Snapshot) {
		return this.jj(...(await this.diffArgs(from, to)));
	}

	async diffPreview(from: Snapshot, to: Snapshot) {
		const args = await this.diffArgs(from, to);
		await this.assertLocation();
		const options = { cwd: this.expected.root, timeout: 30000, signal: this.signal, maxBuffer: 128 * 1024 };
		const result = await this.pi.exec("jj", this.jjArgs(args), options);
		this.signal?.throwIfAborted();
		if ("truncated" in result && result.truncated && result.stdout) return { text: result.stdout, partial: true };
		if (result.code !== 0 || result.killed) throw new Error("Diff failed");
		return { text: result.stdout, partial: false };
	}

	async restore(point: Snapshot, ctx: ExtensionContext, label?: string) {
		if (!ctx.hasUI) return;
		await this.validate(point);
		const head = await this.workspace();
		const current = await this.snapshot(true);
		if (current.treeId === point.treeId) return;
		const target = revision(point.commitId);
		const diff = await this.jj(preview, "diff", "--summary", "--from", "@", "--to", target);
		const changed = new Error("Workspace changed since preview; restore cancelled");
		const check = async () => {
			const state = await this.workspace();
			if (
				state.root !== point.root ||
				state.workspace !== point.workspace ||
				state.commitId !== head.commitId ||
				(await this.snapshot(true)).treeId !== current.treeId
			)
				throw changed;
		};
		await check();
		const message = `${point.workspace}: ${point.root}\nTarget: ${point.commitId}${label ? ` (${label})` : ""}\n${diff}\nCreate a new change? Current files will remain in @-.`;
		const yes = "Yes, restore files";
		const choice = await ctx.ui.select(`Restore JJ files?\n${message}`, ["No, keep current files", yes]);
		if (choice !== yes) return;
		await this.validate(point);
		await check();
		const backup = await this.snapshot();
		if (backup.treeId !== current.treeId || backup.root !== point.root || backup.workspace !== point.workspace)
			throw changed;
		// Constrain both operations inside JJ as well: implicit snapshots must
		// invalidate the destination rather than overwrite a concurrent edit.
		await this.jj("new", `@ & ${revision(backup.commitId)}`);
		const child = await this.workspace();
		if (
			child.root !== point.root ||
			child.workspace !== point.workspace ||
			(await this.log(read, "@-")) !== backup.commitId ||
			(await this.tree(child.commitId)) !== backup.treeId
		)
			throw changed;
		await this.jj("restore", "--from", target, "--into", `(${safeTip}) & ${revision(child.commitId)}`);
		if ((await this.snapshot(true)).treeId !== point.treeId)
			throw new Error(`Restore incomplete; previous commit: ${backup.commitId}`);
		ctx.ui.notify(`Restored files. Previous commit (@-): ${backup.commitId}`, "info");
	}

	async newChange() {
		const current = await this.snapshot();
		await this.jj("new", `@ & ${revision(current.commitId)}`);
	}
}
