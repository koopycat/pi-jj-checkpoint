import { lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

interface Candidate {
	cwd: string;
	root: string;
	dev: number;
	ino: number;
}

export interface Workspace extends Candidate {
	workspace: string;
}

function hasCode(error: unknown, ...codes: string[]) {
	return error instanceof Error && "code" in error && typeof error.code === "string" && codes.includes(error.code);
}

async function marker(path: string) {
	try {
		return await lstat(path);
	} catch (error) {
		if (!hasCode(error, "ENOENT")) throw error;
	}
}

export async function canonicalPath(path: string) {
	if (!isAbsolute(path) || path.includes("\0")) return;
	try {
		return await realpath(path);
	} catch (error) {
		if (!hasCode(error, "ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP", "ENAMETOOLONG")) throw error;
	}
}

export async function candidateWorkspace(path: string): Promise<Candidate | undefined> {
	const cwd = await canonicalPath(path);
	if (!cwd) return;
	try {
		for (let root = cwd; ; root = dirname(root)) {
			// lstat sees broken links and non-directory markers; neither permits an outer fallback.
			const jj = await marker(join(root, ".jj"));
			if (jj) return jj.isDirectory() ? { cwd, root, dev: jj.dev, ino: jj.ino } : undefined;
			if ((await marker(join(root, ".git"))) || dirname(root) === root) return;
		}
	} catch (error) {
		if (!hasCode(error, "ENOTDIR", "EACCES", "EPERM", "ELOOP", "ENAMETOOLONG")) throw error;
	}
}

export function sameCandidate(expected: Candidate, actual?: Candidate) {
	return (
		actual?.cwd === expected.cwd &&
		actual.root === expected.root &&
		actual.dev === expected.dev &&
		actual.ino === expected.ino
	);
}

export async function probeOutput(pi: ExtensionAPI, command: string, args: string[], cwd?: string) {
	try {
		const options = { timeout: 3000, maxBuffer: 128 * 1024, ...(cwd === undefined ? {} : { cwd }) };
		const result = await pi.exec(command, args, options);
		if (result.code === 0 && !result.killed && !("truncated" in result && result.truncated)) {
			return result.stdout.replace(/\n$/, "");
		}
	} catch (error) {
		if (!hasCode(error, "ENOENT", "ENOTDIR", "EACCES", "EPERM")) throw error;
	}
}

export const readOnlyJj = ["--ignore-working-copy", "--at-op=@"];
export const workspaceList = [
	"workspace",
	"list",
	"-T",
	'if(target.current_working_copy(), "[" ++ stringify(root).escape_json() ++ "," ++ json(name) ++ "," ++ json(target.commit_id()) ++ "]\\n")',
];

export function fullId(value: unknown): value is string {
	return typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
}

export async function selectWorkspace(output: string, root: string) {
	// current_working_copy() matches the commit, not the workspace. Separate rows by root.
	let match: { root: string; workspace: string; commitId: string } | undefined;
	for (const line of output.split("\n")) {
		if (!line) continue;
		let row: unknown;
		try {
			row = JSON.parse(line);
		} catch (error) {
			if (error instanceof SyntaxError) return;
			throw error;
		}
		if (!Array.isArray(row) || row.length !== 3) return;
		const [reportedRoot, workspace, commitId] = row as unknown[];
		if (typeof reportedRoot !== "string" || typeof workspace !== "string" || !workspace || !fullId(commitId))
			return;
		if ((await canonicalPath(reportedRoot)) !== root) continue;
		if (match) return;
		match = { root, workspace, commitId };
	}
	return match;
}

export function gitTreeArgs(gitDir: string, commitId: string) {
	return [
		"--no-lazy-fetch",
		"--no-replace-objects",
		`--git-dir=${gitDir}`,
		"rev-parse",
		"--verify",
		`${commitId}^{tree}^{object}`,
	];
}

export async function probeWorkspace(pi: ExtensionAPI, candidate: Candidate): Promise<Workspace | undefined> {
	const { root } = candidate;
	const jj = (args: string[]) =>
		probeOutput(pi, "jj", ["--color=never", "--no-pager", "-R", root, ...readOnlyJj, ...args], root);
	const listing = await jj(workspaceList);
	if (!listing) return;
	const state = await selectWorkspace(listing, root);
	if (!state) return;
	const gitDir = await jj(["git", "root"]);
	if (!gitDir || !isAbsolute(gitDir)) return;
	const tree = await probeOutput(pi, "git", gitTreeArgs(gitDir, state.commitId), root);
	if (!fullId(tree) || !sameCandidate(candidate, await candidateWorkspace(candidate.cwd))) return;
	return { ...candidate, workspace: state.workspace };
}
