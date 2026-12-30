import type { Snapshot } from "./types.js";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

export function fullId(value: unknown): value is string {
	return typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
}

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
		private readonly cwd: string,
		private readonly signal?: AbortSignal,
	) {}

	private async run(command: string, args: string[]) {
		this.signal?.throwIfAborted();
		const result = await this.pi.exec(command, args, { cwd: this.cwd, timeout: 30000, signal: this.signal });
		this.signal?.throwIfAborted();
		if (result.code !== 0 || result.killed || ("truncated" in result && result.truncated)) {
			throw new Error(`${command} (${result.code}): ${result.stderr.trim() || "command failed"}`);
		}
		return result.stdout.replace(/\n$/, "");
	}

	private jj(...args: string[]) {
		return this.run("jj", ["--color=never", "--no-pager", ...args]);
	}

	async workspace() {
		const output = await this.jj(
			read,
			"workspace",
			"list",
			"-T",
			'if(target.current_working_copy(), root ++ "\\n" ++ name ++ "\\n" ++ target.commit_id())',
		);
		const [root, workspace, commitId, extra] = output.split("\n");
		if (!root || !workspace || !fullId(commitId) || extra !== undefined) throw new Error("Ambiguous JJ workspace");
		return { root, workspace, commitId };
	}

	private async tree(commitId: string) {
		const dir = await this.jj(read, "git", "root");
		const id = await this.run("git", [
			"--no-replace-objects",
			`--git-dir=${dir}`,
			"rev-parse",
			"--verify",
			`${commitId}^{tree}`,
		]);
		if (!fullId(id)) throw new Error("Invalid Git tree ID");
		return id;
	}

	private log(mode: string, rev: string) {
		return this.jj(...(mode ? [mode] : []), "log", "--no-graph", "-r", rev, "-T", "if(!conflict, commit_id)");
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
		return [read, "diff", "--git", "--from", revision(from.commitId), "--to", revision(to.commitId)];
	}

	async diff(from: Snapshot, to: Snapshot) {
		return this.jj(...(await this.diffArgs(from, to)));
	}

	async diffPreview(from: Snapshot, to: Snapshot) {
		const args = await this.diffArgs(from, to);
		const options = { cwd: this.cwd, timeout: 30000, signal: this.signal, maxBuffer: 128 * 1024 };
		const result = await this.pi.exec("jj", ["--color=never", "--no-pager", ...args], options);
		this.signal?.throwIfAborted();
		if ("truncated" in result && result.truncated && result.stdout) return { text: result.stdout, partial: true };
		if (result.code !== 0 || result.killed) throw new Error("Diff failed");
		return { text: result.stdout, partial: false };
	}

	async restore(point: Snapshot, ctx: ExtensionContext) {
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
		const message = `${point.workspace}: ${point.root}\nTarget: ${point.commitId}\n${diff}\nCreate a new change? Current files will remain in @-.`;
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
		await this.snapshot();
		await this.jj("new");
	}
}
