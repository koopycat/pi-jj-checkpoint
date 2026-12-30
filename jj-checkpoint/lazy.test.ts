import { execFileSync, spawnSync } from "node:child_process";
import {
	accessSync,
	constants,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, relative } from "node:path";

import {
	SessionManager,
	type ExecOptions,
	type ExecResult,
	type ExtensionAPI,
	type ExtensionContext,
	type ExtensionFactory,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import checkpoint from "./index.js";

let temp: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
	temp = realpathSync(mkdtempSync(join(tmpdir(), "jj-checkpoint-lazy-")));
	const home = folder(temp, "home");
	env = {
		...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(GIT_|JJ_|XDG_)/.test(key))),
		HOME: home,
		XDG_CONFIG_HOME: join(home, "config"),
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: join(temp, "no-gitconfig"),
		GIT_TERMINAL_PROMPT: "0",
		JJ_CONFIG: "",
		JJ_USER: "Test",
		JJ_EMAIL: "test@example.org",
	};
});

afterEach(() => {
	rmSync(temp, { recursive: true, force: true });
});

function run(cwd: string, command: "jj" | "git", ...args: string[]) {
	return execFileSync(command, args, { cwd, env, encoding: "utf8", stdio: "pipe", timeout: 5000 }).trim();
}

function folder(...parts: string[]) {
	const path = join(...parts);
	mkdirSync(path, { recursive: true });
	return path;
}

function op(cwd: string) {
	return run(cwd, "jj", "--at-op=@", "--ignore-working-copy", "op", "log", "-n1", "--no-graph", "-T", "id");
}

function contents(root: string) {
	return readdirSync(root, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => relative(root, join(entry.parentPath, entry.name)))
		.sort()
		.map((path) => [path, readFileSync(join(root, path)).toString("base64")]);
}

async function boot(cwd: string, reason: "startup" | "reload" = "startup", path = env.PATH) {
	type Hook = (event: unknown, ctx: ExtensionContext) => unknown;
	const hooks = new Map<string, Hook[]>();
	const commands = new Set<string>();
	const tools = new Map<string, ToolDefinition>();
	const sm = SessionManager.inMemory(cwd);
	const activeTools = new Set(["read"]);
	const ctx = { cwd, hasUI: false, mode: "print", sessionManager: sm } as unknown as ExtensionContext;
	const exec = vi.fn(async (command: string, args: string[], options?: ExecOptions & { maxBuffer?: number }) => {
		const result = spawnSync(command, args, {
			cwd: options?.cwd ?? cwd,
			env: { ...env, PATH: path },
			encoding: "utf8",
			timeout: Math.min(options?.timeout ?? 5000, 5000),
			maxBuffer: options?.maxBuffer ?? 1024 * 1024,
		});
		return {
			code: result.status ?? 1,
			stdout: result.stdout,
			stderr: result.error?.message ?? result.stderr,
			killed: result.signal !== null,
			truncated: result.error && "code" in result.error ? result.error.code === "ENOBUFS" : false,
		} satisfies ExecResult & { truncated: boolean };
	});
	const pi = {
		exec,
		on(event: string, hook: Hook) {
			const handlers = hooks.get(event) ?? [];
			handlers.push(hook);
			hooks.set(event, handlers);
			return () => {
				const index = handlers.indexOf(hook);
				if (index !== -1) handlers.splice(index, 1);
				if (handlers.length === 0) hooks.delete(event);
			};
		},
		registerCommand: (name: string) => commands.add(name),
		registerTool(tool: ToolDefinition) {
			tools.set(tool.name, tool);
			if (
				tool.defaultActive !== false &&
				(!tool.exposure || tool.exposure === "direct" || tool.exposure === "model-only")
			) {
				activeTools.add(tool.name);
			}
		},
		getActiveTools: () => [...activeTools],
		setActiveTools(names: string[]) {
			activeTools.clear();
			for (const name of names) if (name === "read" || tools.has(name)) activeTools.add(name);
		},
		appendEntry: (type: string, data: unknown) => sm.appendCustomEntry(type, data),
	};
	// Pi awaits the factory before session_start. pi.exec defaults to the loader's cwd, not process.cwd().
	await (checkpoint as ExtensionFactory)(pi as unknown as ExtensionAPI);
	for (const hook of [...(hooks.get("session_start") ?? [])]) await hook({ type: "session_start", reason }, ctx);
	async function list() {
		const tool = tools.get("jj_checkpoint_list");
		if (!tool) throw new Error("jj_checkpoint_list not registered");
		const result = await tool.execute(
			"list",
			{},
			undefined,
			undefined,
			ctx as Parameters<ToolDefinition["execute"]>[4],
		);
		return result.content.map((item) => (item.type === "text" ? item.text : "")).join("");
	}
	return { tools, commands, hooks, exec, sm, list, activeTools };
}

function expectInactive(result: Awaited<ReturnType<typeof boot>>) {
	expect({
		tools: [...result.tools.keys()],
		commands: [...result.commands],
		hooks: [...result.hooks.keys()],
		activeTools: [...result.activeTools],
	}).toEqual({ tools: [], commands: [], hooks: [], activeTools: ["read"] });
}

function expectOnlyCwdProbe(result: Awaited<ReturnType<typeof boot>>) {
	const calls = result.exec.mock.calls.map(([command, args]) => [command, args]);
	if (calls.length) expect(calls).toEqual([["/bin/pwd", ["-P"]]]);
}

function expectActive(result: Awaited<ReturnType<typeof boot>>) {
	expect([...result.tools.keys()].sort()).toEqual(["jj_checkpoint_diff", "jj_checkpoint_list", "jj_checkpoint_save"]);
	expect([...result.commands].sort()).toEqual(["jj-checkpoint", "jj-diff", "jj-new", "jj-restore"]);
	expect(result.hooks.get("before_agent_start")).toHaveLength(1);
}

it.each(["ordinary directory", "nested Git directory", "nested gitfile", "broken .jj file", "dangling .jj link"])(
	"registers nothing and runs neither jj nor git: %s",
	async (kind) => {
		const outer = folder(temp, "outer");
		if (kind !== "ordinary directory") run(outer, "jj", "git", "init");
		const inner = folder(outer, "inner");
		if (kind === "nested Git directory") run(inner, "git", "init", "-q");
		if (kind === "nested gitfile") run(inner, "git", "init", "-q", "--separate-git-dir", join(temp, "git-meta"));
		if (kind === "broken .jj file") writeFileSync(join(inner, ".jj"), "not workspace metadata");
		if (kind === "dangling .jj link") symlinkSync(join(temp, "absent"), join(inner, ".jj"), "dir");
		const result = await boot(folder(inner, "src"));
		expectOnlyCwdProbe(result);
		expectInactive(result);
	},
);

it("selects each workspace from a subdirectory even when their working-copy commits are identical", async () => {
	const repo = folder(temp, "repo");
	const other = join(temp, "other");
	run(repo, "jj", "git", "init", "--no-colocate");
	run(repo, "jj", "workspace", "add", "--name", "other", other);
	run(repo, "jj", "edit", "other@");
	const commit = run(repo, "jj", "--at-op=@", "log", "-r", "@", "--no-graph", "-T", "commit_id");
	expect(run(other, "jj", "--at-op=@", "log", "-r", "@", "--no-graph", "-T", "commit_id")).toBe(commit);
	const gitDir = run(repo, "jj", "--at-op=@", "git", "root");
	const treeId = run(repo, "git", `--git-dir=${gitDir}`, "rev-parse", `${commit}^{tree}`);
	const alias = join(temp, "alias");
	symlinkSync(folder(other, "src"), alias, "dir");
	for (const root of [repo, other]) writeFileSync(join(root, "dirty"), "unsnapshotted\n");
	const before = [op(repo), contents(repo), contents(other)];

	for (const cwd of [folder(repo, "src"), alias]) {
		const result = await boot(cwd);
		expectActive(result);
		for (const [root, workspace] of [
			[repo, "default"],
			[other, "other"],
		]) {
			result.sm.appendCustomEntry("jj-checkpoint", {
				version: 2,
				kind: "manual",
				entryId: null,
				name: `marker-${workspace}`,
				root,
				workspace,
				commitId: commit,
				treeId,
			});
		}
		const expected = cwd === alias ? "other" : "default";
		const unexpected = cwd === alias ? "default" : "other";
		const listing = await result.list();
		expect(listing).toContain(`marker-${expected}`);
		expect(listing).not.toContain(`marker-${unexpected}`);
	}

	expect([op(repo), contents(repo), contents(other)]).toEqual(before);
});

it("does not reconcile divergent operations during detection", async () => {
	const repo = folder(temp, "repo");
	run(repo, "jj", "git", "init");
	const head = op(repo);
	run(repo, "jj", `--at-op=${head}`, "describe", "-m", "left");
	run(repo, "jj", `--at-op=${head}`, "describe", "-m", "right");
	expect(() => op(repo)).toThrow(/more than one operation/);
	const before = contents(repo);
	const result = await boot(repo);
	expect(contents(repo)).toEqual(before);
	expectInactive(result);
});

it.each(["jj", "git"] as const)("keeps the extension inert when %s is missing from PATH", async (missing) => {
	const repo = folder(temp, "repo");
	run(repo, "jj", "git", "init");
	const available = missing === "jj" ? "git" : "jj";
	const bin = folder(temp, "bin");
	const executable = (env.PATH ?? "")
		.split(delimiter)
		.map((dir) => join(dir, available))
		.find((candidate) => {
			try {
				accessSync(candidate, constants.X_OK);
				return true;
			} catch {
				return false;
			}
		});
	if (!executable) throw new Error(`Could not locate ${available} for the isolated PATH fixture`);
	symlinkSync(realpathSync(executable), join(bin, available));
	const result = await boot(repo, "startup", bin);
	expectInactive(result);
});

it("re-evaluates the workspace on reload, including a gitfile colocated with .jj", async () => {
	const root = folder(temp, "repo");
	const cwd = folder(root, "src");
	run(root, "git", "init", "-q", "--separate-git-dir", join(temp, "git-meta"));
	const original = await boot(cwd);
	expectOnlyCwdProbe(original);
	expectInactive(original);

	run(root, "jj", "git", "init", "--colocate");
	const head = op(root);
	expectActive(await boot(cwd, "reload"));
	expect(op(root)).toBe(head);

	// A new nearest Git boundary must not be masked by a cached positive result.
	run(cwd, "git", "init", "-q");
	const blocked = await boot(cwd, "reload");
	expectOnlyCwdProbe(blocked);
	expectInactive(blocked);
	expect(op(root)).toBe(head);
});
