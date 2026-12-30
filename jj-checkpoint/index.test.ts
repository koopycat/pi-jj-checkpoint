import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
	createAgentSession, DefaultResourceLoader, ModelRegistry, ModelRuntime, SessionManager, SettingsManager,
	type ExtensionAPI, type ExtensionContext, type SessionMessageEntry,
} from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { history } from "./history.js";
import { Jj } from "./jj.js";
import { candidateWorkspace, probeWorkspace } from "./workspace.js";

import checkpoint from "./index.js";

let temp: string;
let cwd: string;
const env = { ...process.env, JJ_USER: "Test", JJ_EMAIL: "test@example.org", JJ_CONFIG: "" };
function jj(...args: string[]) {
	return execFileSync("jj", args, { cwd, env, encoding: "utf8", stdio: "pipe" }).trim();
}
const write = (value: string) => {
	writeFileSync(join(cwd, "code"), value);
};
const read = () => readFileSync(join(cwd, "code"), "utf8");
const op = () => jj("--ignore-working-copy", "op", "log", "-n1", "--no-graph", "-T", "id");
beforeEach(() => {
	vi.stubEnv("PI_JJ_CHECKPOINT_SEMANTIC", undefined);
	temp = realpathSync(mkdtempSync(join(tmpdir(), "jj-checkpoint-")));
	cwd = join(temp, "repo");
	execFileSync("jj", ["git", "init", cwd], { cwd: temp, env, stdio: "pipe" });
	write("initial");
});
afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(temp, { recursive: true, force: true });
});

type Assistant = Extract<SessionMessageEntry["message"], { role: "assistant" }>;
function assistant(content: Assistant["content"] = []): Assistant {
	return {
		role: "assistant", content, timestamp: Date.now(), api: "openai-completions", provider: "test", model: "test",
		stopReason: content.some((part) => part.type === "toolCall") ? "toolUse" : "stop",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	};
}

function bashCall(command: string) {
	return { type: "toolCall" as const, id: "verify", name: "bash", arguments: { command } };
}

async function runtime(sm = SessionManager.create(cwd, join(temp, "sessions"))) {
	const hooks = new Map<string, (event: unknown, ctx: unknown) => Promise<void>>();
	const commands = new Map<string, (args: string, ctx: unknown) => Promise<void>>();
	const notify = vi.fn();
	const select = vi.fn(async (_title: string, choices: string[]): Promise<string | undefined> => choices[0]);
	const ctx = {
		cwd, sessionManager: sm, hasUI: true, ui: { notify, select }, waitForIdle: async () => {},
		signal: undefined as AbortSignal | undefined,
	};
	type Tool = {
		name: string;
		executionMode: string;
		parameters: { properties: Record<string, unknown> };
		promptGuidelines: string[];
		execute: (
			id: string,
			args: object,
			signal: undefined,
			update: undefined,
			ctx: unknown,
		) => Promise<{ content: { text: string }[] }>;
	};
	const tools = new Map<string, Tool>();
	const exec = vi.fn((command: string, args: string[], options: { cwd?: string }) => {
		const result = spawnSync(command, args, { cwd: options.cwd ?? cwd, env, encoding: "utf8" });
		return Promise.resolve({ ...result, code: result.status });
	});
	const settings = { shellCommandPrefix: undefined as string | undefined };
	const bash = { name: "bash", sourceInfo: { source: "builtin", path: "builtin:bash" } };
	const pi = {
		getSettings: () => settings,
		getAllTools: () => [bash],
		registerTool: (tool: Tool) => tools.set(tool.name, tool),
		on: hooks.set.bind(hooks),
		registerCommand: (key: string, command: { handler: (args: string, ctx: unknown) => Promise<void> }) =>
			commands.set(key, command.handler),
		appendEntry: (type: string, data: unknown) => {
			sm.appendCustomEntry(type, data);
		},
		exec,
	} as unknown as ExtensionAPI;
	await checkpoint(pi);
	const adapter = async () => {
		const candidate = await candidateWorkspace(cwd);
		const workspace = candidate && (await probeWorkspace(pi, candidate));
		if (!workspace) throw new Error("Expected a JJ workspace in this test");
		return new Jj(pi, workspace, cwd);
	};
	function emit(type: string, event: unknown = {}) {
		const handler = hooks.get(type);
		if (!handler) throw new Error(type);
		return handler(event, ctx);
	}
	async function command(name: string, args = "") {
		const handler = commands.get(name);
		if (!handler) throw new Error(name);
		await handler(args, ctx);
	}
	async function turn(value?: string) {
		await emit("before_agent_start");
		const user = sm.appendMessage({ role: "user", content: "prompt", timestamp: Date.now() });
		const messageEntryId = sm.appendMessage(assistant());
		if (value) write(value);
		const tool = sm.appendMessage({
			role: "toolResult",
			toolName: "bash",
			toolCallId: "call",
			content: [],
			isError: false,
			timestamp: Date.now(),
		});
		await emit("turn_end", { messageEntryId, toolResultEntryIds: [tool], turnIndex: 0 });
		return { user, messageEntryId, tool };
	}
	return {
		sm,
		pi,
		exec,
		settings,
		bash,
		hooks,
		commands,
		tools,
		async call(name: string, args = {}) {
			const tool = tools.get(`jj_checkpoint_${name}`);
			if (!tool) throw new Error(name);
			const result = await tool.execute("call", args, undefined, undefined, ctx);
			return result.content.map((c) => c.text).join("");
		},
		emit,
		command,
		turn,
		notify,
		select,
		ctx,
		adapter,
		points: () => history(sm.getEntries(), sm.getBranch()),
	};
}

it("preserves manual edits as parent and never touches a second workspace or its bookmark", async () => {
	const r = await runtime();
	const adapter = await r.adapter();
	const target = await adapter.snapshot();
	jj("workspace", "add", "--name", "other", join(temp, "other"));
	jj("bookmark", "create", "external", "-r", "other@");
	const external = () =>
		jj("--ignore-working-copy", "log", "-r", "other@ & external", "--no-graph", "-T", "commit_id");
	const before = external();
	expect(before).toHaveLength(40);
	write("manual");
	const context = r.ctx as unknown as ExtensionContext;
	const previous = op();
	await adapter.restore(target, context);
	expect(op()).toBe(previous);
	expect(read()).toBe("manual");
	expect(r.select.mock.calls[0]?.[0]).toContain("code");
	expect(r.select.mock.calls[0]?.[1]).toEqual(["No, keep current files", "Yes, restore files"]);
	r.select.mockResolvedValue("Yes, restore files");
	await adapter.restore(target, context);
	expect(read()).toBe("initial");
	expect(jj("file", "show", "-r", "@-", "code")).toBe("manual");
	expect(external()).toBe(before);
}, 20000);

it("fails closed on drift, missing revision, wrong workspace or no UI", async () => {
	const r = await runtime();
	const adapter = await r.adapter();
	const target = await adapter.snapshot();
	write("manual");
	const ctx = r.ctx as unknown as ExtensionContext;
	await adapter.restore(target, { ...ctx, hasUI: false });
	await expect(adapter.restore({ ...target, workspace: "other" }, ctx)).rejects.toThrow(/workspace/);
	await expect(adapter.restore({ ...target, commitId: "a".repeat(40) }, ctx)).rejects.toThrow();
	expect(r.select).not.toHaveBeenCalled();
	r.select.mockImplementation(async () => {
		write("during dialog");
		return "Yes, restore files";
	});
	const before = op();
	await expect(adapter.restore(target, ctx)).rejects.toThrow(/changed/);
	expect(read()).toBe("during dialog");
	expect(op()).toBe(before);
}, 20000);

it("records exact turns, not reads or descriptions, and diffs saved trees after resume", async () => {
	const r = await runtime();
	r.sm.appendCustomEntry("jj-checkpoint", { entryId: "old", opId: "legacy" });
	r.sm.appendCustomEntry("jj-feature", { name: "obsolete" });
	await r.emit("session_start", { reason: "startup" });
	const first = await r.turn("one");
	jj("describe", "-m", "mine");
	await r.turn();
	await r.turn("two");
	await r.command("jj-checkpoint", "named");
	expect(r.points().map((p) => p.kind)).toEqual(["baseline", "turn", "turn", "manual"]);
	expect(r.points()[1]).toMatchObject({
		version: 2,
		entryId: first.messageEntryId,
		toolResultEntryIds: [first.tool],
		workspace: "default",
	});
	expect(jj("log", "-r", "@", "--no-graph", "-T", "description")).toBe("mine");
	write("later");
	const resumed = await runtime(SessionManager.open(String(r.sm.getSessionFile())));
	await resumed.emit("session_start", { reason: "resume" });
	expect(resumed.points()).toEqual(r.points());
	expect(resumed.select).toHaveBeenCalledOnce();
	expect(resumed.select.mock.calls[0]?.[1][0]).toMatch(/^No/);
	resumed.select
		.mockImplementationOnce(async (_, choices) => choices[1])
		.mockImplementationOnce(async (_, choices) => choices[2]);
	await resumed.command("jj-diff");
	const rows = resumed.select.mock.calls[1]?.[1];
	expect(rows).toEqual(resumed.select.mock.calls[2]?.[1]);
	expect(rows?.[0]).toContain("Before prompt");
	expect(rows?.[1]).toMatch(/^2\. \d\d-\d\d \d\d:\d\dZ  bash  [a-f0-9]{10}$/);
	expect(rows?.[3]).toContain("Manual: named");
	expect(resumed.notify).toHaveBeenCalledWith(expect.stringMatching(/-one[\s\S]*\+two/), "info");
	expect(read()).toBe("later");
}, 20000);

it("picks old V2 records by row and restores only on explicit approval", async () => {
	const r = await runtime();
	await r.emit("session_start", { reason: "startup" });
	const snapshot = await (await r.adapter()).snapshot();
	const data = { version: 2, ...snapshot, kind: "turn", entryId: "missing", toolResultEntryIds: [] };
	r.sm.appendCustomEntry("jj-checkpoint", data);
	const manual = { version: 2, ...snapshot, kind: "manual", entryId: null, name: `saved\n${"x".repeat(100)}` };
	r.sm.appendCustomEntry("jj-checkpoint", manual);
	r.sm.appendCustomEntry("jj-checkpoint", manual);
	write("later");
	const before = op();
	await r.command("jj-restore");
	const rows = r.select.mock.calls[0]?.[1];
	expect(rows?.[0]).toContain("Files changed");
	expect(rows?.[1]).toContain("Manual: saved x");
	expect(rows?.[1]?.length).toBeLessThan(75);
	expect(new Set(rows).size).toBe(3);
	expect(r.select.mock.calls[1]?.[1][0]).toMatch(/^No/);
	for (const answer of [undefined, "Yes"]) {
		r.select.mockImplementationOnce(async (_, choices) => choices[2]).mockResolvedValueOnce(answer);
		await r.command("jj-restore");
	}
	expect(op()).toBe(before);
	expect(read()).toBe("later");
	r.select.mockImplementationOnce(async (_, choices) => choices[1]).mockResolvedValueOnce("Yes, restore files");
	await r.command("jj-restore");
	expect(read()).toBe("initial");
	expect(jj("file", "show", "-r", "@-", "code")).toBe("later");
}, 20000);

it("waits for successful tree navigation and resolves only the selected ancestry", async () => {
	const r = await runtime();
	await r.emit("session_start", { reason: "startup" });
	const first = await r.turn("one");
	const second = await r.turn("two");
	r.select.mockResolvedValue("Yes, restore files");
	const cancel = new AbortController();
	await r.emit("session_before_tree", { preparation: { targetId: first.tool }, signal: cancel.signal });
	cancel.abort();
	expect(r.select).not.toHaveBeenCalled();
	expect(read()).toBe("two");
	await r.emit("session_before_tree", {
		preparation: { targetId: second.user },
		signal: new AbortController().signal,
	});
	r.sm.branch(first.tool);
	await r.emit("session_tree");
	expect(read()).toBe("one");
	await r.turn("sibling");
	expect(r.points()).toHaveLength(3);
	await r.emit("session_before_tree", {
		preparation: { targetId: second.messageEntryId },
		signal: new AbortController().signal,
	});
	r.sm.branch(second.messageEntryId);
	await r.emit("session_tree");
	expect(read()).toBe("two");
}, 20000);

it("follows Pi's copied path before a fork and at a clone, including a terminal assistant", async () => {
	const r = await runtime();
	await r.emit("session_start", { reason: "startup" });
	const first = await r.turn("one");
	write("manual");
	const second = await r.turn("two");
	const previousSessionFile = String(r.sm.getSessionFile());
	for (const [id, expected] of [
		[r.sm.getEntry(second.user)?.parentId, "manual"],
		[first.messageEntryId, "one"],
	] as const) {
		const source = SessionManager.open(previousSessionFile, join(temp, "sessions"));
		const copy = await runtime(SessionManager.open(String(source.createBranchedSession(String(id)))));
		copy.select.mockResolvedValue("Yes, restore files");
		await copy.emit("session_start", { reason: "fork", previousSessionFile });
		expect(read()).toBe(expected);
		expect(copy.points().at(-1)?.treeId).toBe((await (await copy.adapter()).snapshot()).treeId);
	}
}, 20000);

it("does not register anything or start JJ or Git outside a workspace", async () => {
	cwd = temp;
	const r = await runtime();
	expect(r.tools.size).toBe(0);
	expect(r.commands.size).toBe(0);
	expect(r.hooks.size).toBe(0);
	expect(r.exec.mock.calls.map(([command]) => command)).toEqual(["/bin/pwd"]);
	expect(r.notify).not.toHaveBeenCalled();
});

it("stops the live runtime if a Git boundary appears or the session cwd changes", async () => {
	const root = cwd;
	cwd = join(root, "packages");
	mkdirSync(cwd);
	const r = await runtime();
	const before = op();
	r.exec.mockClear();
	mkdirSync(join(cwd, ".git"));
	await r.command("jj-new");
	expect(r.notify).toHaveBeenCalledWith(expect.stringContaining("changed; reload Pi"), "error");
	expect(r.exec).not.toHaveBeenCalled();
	expect(op()).toBe(before);
	r.ctx.cwd = root;
	await expect(r.call("save", { name: "wrong cwd" })).rejects.toThrow(/failed/);
	expect(r.exec).not.toHaveBeenCalled();
});

it("returns the appended ID before tool results, lists repeated names and compares historical trees", async () => {
	const r = await runtime();
	await r.emit("session_start");
	expect([...r.tools.values()].map((t) => t.executionMode)).toEqual(["sequential", "sequential", "sequential"]);
	await r.turn("one");
	const save = async () => {
		const response = await r.call("save", { name: " same " });
		const id = String(r.sm.getLeafId());
		expect(response).toContain(id);
		return id;
	};
	const from = await save();
	const copy = await save();
	expect(copy).not.toBe(from);
	expect(await r.call("diff", { from, to: copy })).toContain("Identical trees");
	write("two");
	const to = await save();
	write("private later");
	const before = op();
	const resumed = await runtime(SessionManager.open(String(r.sm.getSessionFile())));
	const text = await resumed.call("list");
	for (const id of [from, copy, to]) expect(text).toContain(id);
	expect(text).toContain("Manual: same");
	expect(text).not.toContain(cwd);
	expect(text).not.toContain(String(r.points().at(-1)?.commitId));
	const patch = await resumed.call("diff", { from, to });
	expect(patch).toMatch(/-one[\s\S]*\+two/);
	expect(patch).not.toContain("private later");
	expect(op()).toBe(before);
}, 20000);

it("excludes sibling turns even on shared messages, foreign workspaces, revisions and invalid records", async () => {
	const r = await runtime();
	await r.emit("session_start");
	const turn = await r.turn("one");
	const sibling = r.sm.getLeafId();
	r.sm.branch(turn.tool);
	await r.command("jj-checkpoint", "current");
	const from = r.sm.getLeafId();
	const point = r.points().at(-1);
	const foreign = r.sm.appendCustomEntry("jj-checkpoint", { ...point, workspace: "other", name: "private" });
	const invalid = r.sm.appendCustomEntry("jj-checkpoint", { ...point, commitId: "@", name: "private" });
	const text = await r.call("list");
	expect(text).not.toContain("private");
	expect(text).not.toContain(String(sibling));
	for (const to of [sibling, foreign, invalid, from, turn.tool, "@", point?.commitId, "all()"])
		await expect(r.call("diff", { from, to })).rejects.toThrow(/IDs/);
	const missing = r.sm.appendCustomEntry("jj-checkpoint", { ...point, commitId: "a".repeat(40) });
	await expect(r.call("diff", { from, to: missing })).rejects.toThrow(/availability/);
}, 20000);

it("bounds list and diff without spilling omitted content", async () => {
	const r = await runtime();
	await r.command("jj-checkpoint", "initial");
	const from = r.sm.getLeafId();
	for (let i = 0; i < 32; i++) r.sm.appendCustomEntry("jj-checkpoint", r.points()[0]);
	expect(await r.call("list")).toContain("offset=30");
	expect(await r.call("list", { offset: 30 })).toContain(String(from));
	for (const content of ["line\n".repeat(600), "ü".repeat(15000)]) {
		write(`${content}omitted`);
		await r.call("save", { name: "big" });
		const patch = await r.call("diff", { from, to: r.sm.getLeafId() });
		expect(patch).toContain("Diff truncated");
		expect(patch).not.toContain("omitted");
		expect(Buffer.byteLength(patch)).toBeLessThan(17000);
	}
}, 20000);

it("never reports success on bad names, silent or throwing append, or protected snapshots", async () => {
	const r = await runtime();
	for (const name of [" ", "x\ny", "x\u001b", "x".repeat(81)])
		await expect(r.call("save", { name })).rejects.toThrow(/name/);
	const save = () => r.call("save", { name: "test" });
	await save();
	vi.spyOn(r.pi, "appendEntry")
		.mockImplementationOnce(() => {})
		.mockImplementationOnce(() => {
			throw new Error("private");
		});
	await expect(save()).rejects.toThrow(/verify/);
	await expect(save()).rejects.toThrow(/^JJ checkpoint save failed/);
	jj("bookmark", "create", "keep");
	write("edit");
	await expect(save()).rejects.toThrow(/failed/);
	expect(r.points()).toHaveLength(1);
	expect(r.notify).not.toHaveBeenCalled();
}, 20000);

it("does not snapshot through a bookmark or rebase a child", async () => {
	const r = await runtime();
	jj("bookmark", "create", "keep");
	const before = op();
	write("edit");
	await expect((await r.adapter()).snapshot()).rejects.toThrow(/Protected/);
	expect(op()).toBe(before);
	expect(read()).toBe("edit");
});

it("stores intent milestones on the active path, keeps turn history, and exposes historical diff and confirmed restore", async () => {
	const r = await runtime();
	await r.turn();
	const save = (purpose: string, name: string) => r.call("save", { purpose, name });
	await expect(save("verified", "pnpm test")).rejects.toThrow(/purpose/);
	expect(await save("implemented", "No edits")).toMatch(/^No JJ milestone/);
	expect(await save("before_refactor", " Routing design ")).toContain("Before refactor: Routing design");
	const from = r.sm.getLeafId();
	expect(await save("before_refactor", "Routing design")).toContain(`Existing JJ checkpoint: ${from}`);
	expect(await save("before_alternative", "Try a queue")).toContain("Before alternative: Try a queue");
	const editTurn = await r.turn("queued");
	expect(r.points().at(-1)?.kind).toBe("turn");
	expect(await save("implemented", "Queue routing")).toContain("Implemented: Queue routing");
	const to = r.sm.getLeafId();
	expect(await save("implemented", "Queue routing")).toContain(`Existing JJ checkpoint: ${to}`);
	expect(await save("implemented", "Different label")).toMatch(/^No JJ milestone/);
	await r.call("save", { name: "Requested manually" });
	const resumed = await runtime(SessionManager.open(String(r.sm.getSessionFile())));
	const list = await resumed.call("list", { milestonesOnly: true });
	expect(list).toContain("3 checkpoints");
	expect(list).toContain(`${to} `);
	expect(list).not.toContain("Requested manually");
	expect(await resumed.call("list", { milestonesOnly: true, offset: 1 })).not.toContain(`${to} `);
	const diff = await resumed.call("diff", { from, to });
	expect(diff).toMatch(/Before refactor: Routing design.*Implemented: Queue routing/);
	expect(diff).toMatch(/-initial[\s\S]*\+queued/);
	write("newer");
	await resumed.emit("session_start", { reason: "resume" });
	expect(read()).toBe("newer");
	resumed.select.mockImplementationOnce(async (_, choices) => choices.find((row) => row.includes("Implemented:")))
		.mockResolvedValueOnce("Yes, restore files");
	await resumed.command("jj-restore");
	expect(resumed.select.mock.calls.at(-1)?.[0]).toContain("Implemented: Queue routing");
	expect(read()).toBe("queued");
	resumed.sm.branch(editTurn.tool);
	expect(await resumed.call("list", { milestonesOnly: true })).not.toContain(`${to} `);
}, 20000);

it("turns off semantic triggers and guidance without affecting manual tools or existing milestones", async () => {
	const original = await runtime();
	await original.turn();
	await original.call("save", { purpose: "before_refactor", name: "Routing" });
	vi.stubEnv("PI_JJ_CHECKPOINT_SEMANTIC", "0");
	const off = await runtime(SessionManager.open(String(original.sm.getSessionFile())));
	expect(off.hooks.has("tool_call")).toBe(false);
	expect(off.tools.get("jj_checkpoint_save")?.parameters.properties).not.toHaveProperty("purpose");
	expect(off.tools.get("jj_checkpoint_save")?.promptGuidelines.join()).not.toContain("before_refactor");
	await expect(off.call("save", { purpose: "implemented", name: "Routing" })).rejects.toThrow(/purpose/);
	await off.call("save", { name: "manual" });
	await off.turn("new code");
	expect(off.points().at(-1)?.kind).toBe("turn");
	expect(await off.call("list", { milestonesOnly: true })).toContain("Before refactor: Routing");
}, 20000);

it("fails closed on lookalikes, siblings, wrong backend/cwd, input rewrites, failures and aborts", async () => {
	vi.stubEnv("BASH_ENV", undefined);
	vi.stubEnv("ENV", undefined);
	const r = await runtime();
	const command = "just check";
	const ok = { exit_code: 0, output: "not checkpoint metadata" };
	async function start(text = command, { nested = false, sibling = false } = {}) {
		const call = bashCall(text);
		r.sm.appendMessage(assistant([call, ...(sibling ? [{ ...call, id: "other" }] : [])]));
		await r.emit("tool_call", { ...call, toolCallId: call.id, toolName: call.name, input: call.arguments,
			...(nested ? { parentToolCallId: "parent" } : {}) });
	}
	async function end({ input = command, status = ok as unknown, error = false, noResult = false } = {}) {
		const base = { toolCallId: "verify", toolName: "bash", isError: error };
		if (!noResult) await r.emit("tool_result", { ...base, input: { command: input }, structuredContent: status });
		await r.emit("tool_execution_end", { ...base, durationMs: noResult ? undefined : 1,
			result: { structuredContent: status, content: [{ type: "text", text: "All tests passed" }] } });
	}
	for (const text of ["echo 'just check'", "just check && true", "just test;", "just test\necho ok", "pnpm test --filter x",
		"pytest -k small", "cd other && pytest", "pytest | tee out", "pytest > out", "CI=1 pnpm lint", "pnpm run test"]) {
		await start(text);
		await end({ input: text });
	}
	await start(command, { nested: true });
	await end();
	await start(command, { sibling: true });
	await end();
	r.settings.shellCommandPrefix = "cd other";
	await start();
	await end();
	r.settings.shellCommandPrefix = undefined;
	r.bash.sourceInfo.path = "extension.ts";
	await start();
	await end();
	r.bash.sourceInfo.path = "builtin:bash";
	await start();
	r.ctx.cwd = temp;
	await end();
	r.ctx.cwd = cwd;
	await start();
	await end({ input: "echo fake" });
	await start();
	await end({ status: { exit_code: 2, output: "success-looking prose" } });
	await start();
	await end({ status: { output: "exit_code: 0" } });
	await start();
	await end({ error: true });
	await start();
	await end({ noResult: true });
	const abort = new AbortController();
	r.ctx.signal = abort.signal;
	await start();
	abort.abort();
	await end();
	expect(r.points()).toEqual([]);
	expect(r.notify).not.toHaveBeenCalled();
	r.ctx.signal = undefined;
	for (const [text, expected] of [
		["\t just\tcheck ", "just check"], ["just test", "just test"], ["pnpm test", "pnpm test"],
		["pnpm lint", "pnpm lint"], ["pnpm typecheck", "pnpm typecheck"], ["pytest", "pytest"],
	] as const) {
		await start(text);
		await end({ input: text });
		expect(r.points().at(-1)).toMatchObject({ kind: "milestone", milestone: { purpose: "verified", command: expected } });
	}
	expect(r.points()).toHaveLength(6);
}, 20000);

async function sdkRuntime(tools: string[]) {
	vi.stubEnv("PI_OFFLINE", "1");
	vi.stubEnv("GIT_CONFIG_GLOBAL", join(temp, "no-gitconfig"));
	vi.stubEnv("BASH_ENV", undefined);
	vi.stubEnv("ENV", undefined);
	vi.stubEnv("JJ_USER", "Test");
	vi.stubEnv("JJ_EMAIL", "test@example.org");
	vi.stubEnv("JJ_CONFIG", "");
	const agentDir = join(temp, "agent");
	mkdirSync(agentDir);
	const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: join(agentDir, "models.json") });
	await modelRuntime.setRuntimeApiKey("openai", "fixture-only");
	const model = new ModelRegistry(modelRuntime).find("openai", "gpt-4o");
	if (!model) throw new Error("Missing fixture model");
	const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, cacheWarming: "off" });
	const resourceLoader = new DefaultResourceLoader({ cwd, agentDir, settingsManager, extensionFactories: [checkpoint] });
	await resourceLoader.reload();
	const sm = SessionManager.create(cwd, join(temp, "sessions"));
	const { session } = await createAgentSession({
		cwd, agentDir, modelRuntime, model, resourceLoader, settingsManager, sessionManager: sm, tools,
	});
	async function call(prompt: string, tool: Omit<Extract<Assistant["content"][number], { type: "toolCall" }>, "id">) {
		const id = `fixture-${sm.getEntries().length}`;
		let first = true;
		session.agent.streamFunction = (model) => {
			const message = { ...assistant(first ? [{ ...tool, id }] : []), model: model.id, provider: model.provider, api: model.api };
			first = false;
			// Only the provider stream is synthetic. Pi dispatches the real tools and hooks.
			return {
				async *[Symbol.asyncIterator]() { yield { type: "done", message }; },
				async result() { return message; },
			} as unknown as Awaited<ReturnType<typeof session.agent.streamFunction>>;
		};
		await session.prompt(prompt);
		const entry = sm.getBranch().findLast((entry) =>
			entry.type === "message" && entry.message.role === "toolResult" && entry.message.toolCallId === id);
		if (entry?.type !== "message" || entry.message.role !== "toolResult") throw new Error("Missing fixture tool result");
		return entry.message;
	}
	return { session, sm, call };
}

it("saves explicit manual tool checkpoints through Pi even when implemented is skipped", async () => {
	const tool = "jj_checkpoint_save";
	const { session, sm, call } = await sdkRuntime([tool]);
	try {
		const save = (prompt: string, args: { name: string; purpose?: string }) =>
			call(prompt, { type: "toolCall", name: tool, arguments: args });
		const text = (result: Awaited<ReturnType<typeof save>>) =>
			result.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("\n");
		const points = () => history(sm.getEntries(), sm.getBranch());
		const skipped = await save("Mark the implementation", { name: "No file edits", purpose: "implemented" });
		expect(skipped.isError).toBe(false);
		expect(text(skipped)).toMatch(/^No JJ milestone/);
		expect(points().map((point) => point.kind)).toEqual(["baseline"]);
		const treeId = points()[0]?.treeId;

		const manual = { name: "Stable state", purpose: "manual" };
		const manualIds = new Set<string>();
		for (const args of [manual, manual, { name: "Legacy manual" }]) {
			const result = await save("Save the current state explicitly", args);
			expect(result.isError, text(result)).toBe(false);
			const entry = sm.getBranch().findLast((entry) => entry.type === "custom" && entry.customType === "jj-checkpoint");
			if (!entry) throw new Error("Missing fixture checkpoint");
			expect(text(result)).toBe(`Saved JJ checkpoint: ${entry.id}`);
			expect(points().at(-1)).toMatchObject({ kind: "manual", name: args.name, treeId });
			manualIds.add(entry.id);
		}
		expect(manualIds.size).toBe(3);
		expect(text(skipped)).toContain("Do not retry");
		expect(text(skipped)).toContain('purpose="manual"');
	} finally {
		session.dispose();
	}
}, 20000);

it("observes actual Pi bash lifecycle with pnpm, dedups across prompts, and rejects failing or tree-changing tests", async () => {
	writeFileSync(join(cwd, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
	writeFileSync(join(cwd, "suite.test.cjs"), `
const { test } = require('node:test');
const { strictEqual } = require('node:assert');
const { readFileSync, writeFileSync } = require('node:fs');
test('fixture', () => {
  console.log('fixture output intentionally not in checkpoint');
  const value = readFileSync('code', 'utf8');
  if (value === 'change') writeFileSync('code', 'changed by test');
  else strictEqual(value, 'initial');
});
`);
	const { session, sm, call } = await sdkRuntime(["bash"]);
	try {
		expect(session.getActiveToolNames()).toEqual(["bash"]);
		expect(session.systemPrompt).not.toContain("jj_checkpoint_save");
		async function run(command: string, isError: boolean) {
			const result = await call("Run the fixture command", bashCall(command));
			expect(result.isError).toBe(isError);
		}
		const milestones = () => history(sm.getEntries(), sm.getBranch()).filter((p) => p.kind === "milestone");
		await run("pnpm test", false);
		await run("pnpm test", false);
		await run("echo 'pnpm test passed'", false);
		await run("pnpm test && true", false);
		expect(milestones()).toHaveLength(1);
		expect(milestones()[0]).toMatchObject({ version: 2, milestone: { purpose: "verified", command: "pnpm test" } });
		expect(Object.keys(milestones()[0] ?? {}).sort()).toEqual(["commitId", "entryId", "kind", "milestone", "root", "treeId", "version", "workspace"]);
		expect(JSON.stringify(milestones())).not.toContain("fixture output");
		write("fail");
		await run("pnpm test", true);
		write("change");
		await run("pnpm test", false);
		expect(read()).toBe("changed by test");
		expect(milestones()).toHaveLength(1);
		expect(history(sm.getEntries(), sm.getBranch()).at(-1)?.kind).toBe("turn");
	} finally {
		session.dispose();
	}
}, 30000);
