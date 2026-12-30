import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SessionManager, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { history } from "./history.js";
import { Jj } from "./jj.js";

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
	temp = mkdtempSync(join(tmpdir(), "jj-checkpoint-"));
	cwd = join(temp, "repo");
	execFileSync("jj", ["git", "init", cwd], { cwd: temp, env, stdio: "pipe" });
	write("initial");
});
afterEach(() => {
	rmSync(temp, { recursive: true, force: true });
});

function runtime(sm = SessionManager.create(cwd, join(temp, "sessions"))) {
	const hooks = new Map<string, (event: unknown, ctx: unknown) => Promise<void>>();
	const commands = new Map<string, (args: string, ctx: unknown) => Promise<void>>();
	const notify = vi.fn();
	const select = vi.fn(async (_title: string, choices: string[]): Promise<string | undefined> => choices[0]);
	const ctx = { cwd, sessionManager: sm, hasUI: true, ui: { notify, select }, waitForIdle: async () => {} };
	type Tool = {
		name: string;
		executionMode: string;
		execute: (
			id: string,
			args: object,
			signal: undefined,
			update: undefined,
			ctx: unknown,
		) => Promise<{ content: { text: string }[] }>;
	};
	const tools = new Map<string, Tool>();
	const setActiveTools = vi.fn();
	const pi = {
		registerTool: (tool: Tool) => tools.set(tool.name, tool),
		getActiveTools: () => ["read", "jj_checkpoint_diff"],
		setActiveTools,
		on: hooks.set.bind(hooks),
		registerCommand: (key: string, command: { handler: (args: string, ctx: unknown) => Promise<void> }) =>
			commands.set(key, command.handler),
		appendEntry: (type: string, data: unknown) => {
			sm.appendCustomEntry(type, data);
		},
		exec(command: string, args: string[], options: { cwd: string }) {
			const result = spawnSync(command, args, { ...options, env, encoding: "utf8" });
			return Promise.resolve({ ...result, code: result.status });
		},
	} as unknown as ExtensionAPI;
	checkpoint(pi);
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
		const messageEntryId = sm.appendMessage({
			role: "assistant",
			content: [],
			timestamp: Date.now(),
			api: "openai-completions",
			provider: "test",
			model: "test",
			stopReason: "stop",
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
		});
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
		setActiveTools,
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
		adapter: new Jj(pi, cwd),
		points: () => history(sm.getEntries(), sm.getBranch()),
	};
}

it("preserves manual edits as parent and never touches a second workspace or its bookmark", async () => {
	const r = runtime();
	const target = await r.adapter.snapshot();
	jj("workspace", "add", "--name", "other", join(temp, "other"));
	jj("bookmark", "create", "external", "-r", "other@");
	const external = () =>
		jj("--ignore-working-copy", "log", "-r", "other@ & external", "--no-graph", "-T", "commit_id");
	const before = external();
	expect(before).toHaveLength(40);
	write("manual");
	const context = r.ctx as unknown as ExtensionContext;
	const previous = op();
	await r.adapter.restore(target, context);
	expect(op()).toBe(previous);
	expect(read()).toBe("manual");
	expect(r.select.mock.calls[0]?.[0]).toContain("code");
	expect(r.select.mock.calls[0]?.[1]).toEqual(["No, keep current files", "Yes, restore files"]);
	r.select.mockResolvedValue("Yes, restore files");
	await r.adapter.restore(target, context);
	expect(read()).toBe("initial");
	expect(jj("file", "show", "-r", "@-", "code")).toBe("manual");
	expect(external()).toBe(before);
}, 20000);

it("fails closed on drift, missing revision, wrong workspace or no UI", async () => {
	const r = runtime();
	const target = await r.adapter.snapshot();
	write("manual");
	const ctx = r.ctx as unknown as ExtensionContext;
	await r.adapter.restore(target, { ...ctx, hasUI: false });
	await expect(r.adapter.restore({ ...target, workspace: "other" }, ctx)).rejects.toThrow(/workspace/);
	await expect(r.adapter.restore({ ...target, commitId: "a".repeat(40) }, ctx)).rejects.toThrow();
	expect(r.select).not.toHaveBeenCalled();
	r.select.mockImplementation(async () => {
		write("during dialog");
		return "Yes, restore files";
	});
	const before = op();
	await expect(r.adapter.restore(target, ctx)).rejects.toThrow(/changed/);
	expect(read()).toBe("during dialog");
	expect(op()).toBe(before);
}, 20000);

it("records exact turns, not reads or descriptions, and diffs saved trees after resume", async () => {
	const r = runtime();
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
	const resumed = runtime(SessionManager.open(String(r.sm.getSessionFile())));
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
	const r = runtime();
	await r.emit("session_start", { reason: "startup" });
	const snapshot = await r.adapter.snapshot();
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
	const r = runtime();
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
	const r = runtime();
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
		const copy = runtime(SessionManager.open(String(source.createBranchedSession(String(id)))));
		copy.select.mockResolvedValue("Yes, restore files");
		await copy.emit("session_start", { reason: "fork", previousSessionFile });
		expect(read()).toBe(expected);
		expect(copy.points().at(-1)?.treeId).toBe((await copy.adapter.snapshot()).treeId);
	}
}, 20000);

it("reports failed jj-new outside a workspace instead of claiming success", async () => {
	cwd = temp;
	const r = runtime();
	await r.emit("session_start", { reason: "startup" });
	expect(r.setActiveTools).toHaveBeenCalledWith(["read"]);
	await expect(r.call("save", { name: "outside" })).rejects.toThrow(/failed/);
	await r.command("jj-new");
	expect(r.notify).toHaveBeenCalledWith(expect.stringContaining("jj ("), "error");
	expect(r.notify).toHaveBeenCalledOnce();
});

it("returns the appended ID before tool results, lists repeated names and compares historical trees", async () => {
	const r = runtime();
	await r.emit("session_start");
	expect(r.setActiveTools).not.toHaveBeenCalled();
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
	const resumed = runtime(SessionManager.open(String(r.sm.getSessionFile())));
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
	const r = runtime();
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
	const r = runtime();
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
	const r = runtime();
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
	const r = runtime();
	jj("bookmark", "create", "keep");
	const before = op();
	write("edit");
	await expect(r.adapter.snapshot()).rejects.toThrow(/Protected/);
	expect(op()).toBe(before);
	expect(read()).toBe("edit");
});
