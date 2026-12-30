import { readFile } from "node:fs/promises";

import { parseSessionEntries, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";

import { checkpointEntries, customType, history } from "./history.js";
import { Jj } from "./jj.js";
import { registerTools, toolNames } from "./tools.js";

import type { Checkpoint } from "./types.js";

function branch(ctx: ExtensionContext, id?: string | null) {
	const sm = ctx.sessionManager;
	return history(sm.getEntries(), id === null ? [] : sm.getBranch(id));
}

const builtins = new Set(["edit", "write", "bash", "powershell", "read", "grep", "find", "ls"]);

function describe(point: Checkpoint, sm: ExtensionContext["sessionManager"]) {
	if (point.kind === "baseline") return "Before prompt";
	if (point.kind === "manual") {
		const name = point.name?.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
		return name ? truncateToWidth(`Manual: ${name}`, 36) : "Manual: unnamed";
	}
	const tools = new Set<string>();
	for (const id of point.toolResultEntryIds ?? []) {
		const entry = sm.getEntry(id);
		if (entry?.type !== "message" || entry.message.role !== "toolResult") continue;
		const name = entry.message.toolName;
		tools.add(builtins.has(name) ? name : "custom tool");
	}
	return tools.size ? truncateToWidth([...tools].join(" + "), 36) : "Files changed";
}

export default function checkpoint(pi: ExtensionAPI) {
	let active = false;
	registerTools(pi, describe);
	async function run(ctx: ExtensionContext, action: (jj: Jj) => Promise<void>) {
		try {
			await action(new Jj(pi, ctx.cwd));
		} catch (error) {
			if (ctx.hasUI) ctx.ui.notify(`jj-checkpoint: ${String(error)}`, "error");
			else throw error;
		}
	}

	async function offer(ctx: ExtensionContext, point?: Checkpoint) {
		if (!active || !ctx.hasUI || !point) return;
		await run(ctx, async (jj) => jj.restore(point, ctx));
	}

	pi.on("session_start", async (event, ctx) => {
		active = false;
		try {
			await new Jj(pi, ctx.cwd).workspace();
			active = true;
		} catch (error) {
			// Register before profiles select tools. Never activate anything on startup.
			const selected = pi.getActiveTools();
			if (selected.some((name) => toolNames.has(name)))
				pi.setActiveTools(selected.filter((name) => !toolNames.has(name)));
			if (branch(ctx).length && ctx.hasUI) ctx.ui.notify(String(error), "warning");
			return;
		}
		// Pi copies the path before the user for /fork and through the selected
		// entry for /clone. Only act in the replacement runtime, never in a gate.
		if (event.reason === "fork" && event.previousSessionFile) {
			const sm = ctx.sessionManager;
			const source = parseSessionEntries(await readFile(event.previousSessionFile, "utf8"));
			const last = history(
				source.filter((e) => e.type !== "session"),
				sm.getBranch(),
			).at(-1);
			// A clone ending exactly on a turn message omits its following custom entry.
			if (last?.kind === "turn" && last.entryId !== branch(ctx).at(-1)?.entryId) pi.appendEntry(customType, last);
		}
		if (event.reason !== "new" && event.reason !== "reload") await offer(ctx, branch(ctx).at(-1));
	});

	let navigation: { point?: Checkpoint; signal: AbortSignal } | undefined;
	pi.on("session_before_tree", (event, ctx) => {
		navigation = { point: branch(ctx, event.preparation.targetId).at(-1), signal: event.signal };
	});
	pi.on("session_tree", async (_event, ctx) => {
		const pending = navigation;
		navigation = undefined;
		if (pending && !pending.signal.aborted) await offer(ctx, pending.point);
	});

	async function capture(
		ctx: ExtensionContext,
		data: Pick<Checkpoint, "kind" | "entryId" | "name" | "toolResultEntryIds">,
	) {
		if (!active && data.kind !== "manual") return;
		await run(ctx, async (jj) => {
			const last = branch(ctx).at(-1);
			const snapshot = await jj.snapshot();
			if (
				last?.root === snapshot.root &&
				last.workspace === snapshot.workspace &&
				last.treeId === snapshot.treeId &&
				data.kind !== "manual"
			)
				return;
			pi.appendEntry(customType, { version: 2, ...snapshot, ...data } satisfies Checkpoint);
		});
	}

	// Before Pi persists the user message, so even a fork before it includes the baseline.
	pi.on("before_agent_start", async (_event, ctx) =>
		capture(ctx, { kind: "baseline", entryId: ctx.sessionManager.getLeafId() }),
	);
	pi.on("turn_end", async (event, ctx) =>
		capture(ctx, {
			kind: "turn",
			entryId: event.messageEntryId,
			toolResultEntryIds: event.toolResultEntryIds,
		}),
	);

	pi.registerCommand("jj-checkpoint", {
		description: "Name the current JJ file state: /jj-checkpoint <name>",
		handler: async (args, ctx) => {
			await ctx.waitForIdle();
			const name = args.trim();
			if (!name) {
				ctx.ui.notify("Usage: /jj-checkpoint <name>", "warning");
				return;
			}
			await capture(ctx, { kind: "manual", name, entryId: ctx.sessionManager.getLeafId() });
		},
	});

	async function pick(ctx: ExtensionContext, title: string) {
		const sm = ctx.sessionManager;
		const points = checkpointEntries(sm.getEntries(), sm.getBranch());
		const labels = points.map(({ point, timestamp }, i) => {
			const date = new Date(timestamp);
			const time = Number.isNaN(date.getTime())
				? "--:--"
				: `${date.toISOString().slice(5, 16).replace("T", " ")}Z`;
			return `${i + 1}. ${time}  ${describe(point, sm)}  ${point.commitId.slice(0, 10)}`;
		});
		if (!points.length) {
			ctx.ui.notify("No V2 checkpoints on this path", "warning");
			return;
		}
		const selected = await ctx.ui.select(title, labels);
		return selected ? points[labels.indexOf(selected)]?.point : undefined;
	}

	pi.registerCommand("jj-diff", {
		description: "Compare two historical checkpoints on this branch",
		handler: async (_, ctx) =>
			run(ctx, async (jj) => {
				if (!ctx.hasUI) return;
				const from = await pick(ctx, "Diff from");
				if (!from) return;
				const to = await pick(ctx, "Diff to");
				if (to) ctx.ui.notify((await jj.diff(from, to)) || "Identical trees", "info");
			}),
	});
	pi.registerCommand("jj-restore", {
		description: "Preview and restore a historical checkpoint",
		handler: async (_, ctx) => {
			await ctx.waitForIdle();
			if (!ctx.hasUI) return;
			const point = await pick(ctx, "Restore checkpoint");
			if (point) await offer(ctx, point);
		},
	});

	pi.registerCommand("jj-new", {
		description: "Create a new JJ change",
		handler: async (_, ctx) =>
			run(ctx, async (jj) => {
				await ctx.waitForIdle();
				await jj.newChange();
				ctx.ui.notify("Created new change", "info");
			}),
	});
}
