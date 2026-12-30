import { isToolCallEventType } from "@earendil-works/pi-coding-agent";

import { Jj } from "./jj.js";
import { milestoneLabel, saveMilestone } from "./milestones.js";
import { isVerificationCommand, type Snapshot, type VerificationCommand } from "./types.js";

import type { Workspace } from "./workspace.js";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

function checkCommand(input: unknown) {
	// Not a shell parser: no arguments, operators, quoting, or newlines.
	if (typeof input !== "string" || /[^a-z \t]/.test(input)) return;
	const command = input.trim().replace(/[ \t]+/g, " ");
	if (isVerificationCommand(command)) return command;
}

function exitedZero(status: unknown) {
	return status !== null && typeof status === "object" && "exit_code" in status && status.exit_code === 0;
}

export function observeVerification(pi: ExtensionAPI, workspace: Workspace) {
	if (workspace.cwd !== workspace.root) return;
	let pending:
		| { id: string; entryId: string; command: VerificationCommand; before: Snapshot; signal?: AbortSignal; succeeded?: boolean }
		| undefined;

	pi.on("tool_call", async (event, ctx) => {
		if (event.parentToolCallId) return;
		pending = undefined;
		if (!isToolCallEventType("bash", event)) return;
		const command = checkCommand(event.input.command);
		if (!command || ctx.signal?.aborted) return;
		const entry = ctx.sessionManager.getLeafEntry();
		if (entry?.type !== "message" || entry.message.role !== "assistant") return;
		const calls = entry.message.content.filter((part) => part.type === "toolCall");
		// Parallel siblings can change what the command actually sees, even if they undo the change.
		const [call] = calls;
		if (
			calls.length !== 1 || call?.id !== event.toolCallId || call.name !== "bash" ||
			checkCommand(call.arguments.command) !== command
		) return;
		const source = pi.getAllTools().find((tool) => tool.name === "bash")?.sourceInfo;
		const { shellPath, shellCommandPrefix } = pi.getSettings();
		if (
			source?.source !== "builtin" || source.path !== "builtin:bash" ||
			shellPath || shellCommandPrefix || process.env.BASH_ENV || process.env.ENV
		) return;
		try {
			const signal = ctx.signal;
			// Integrate once before execution so the exact tree tested is a restorable revision.
			const before = await new Jj(pi, workspace, ctx.cwd, signal).snapshot();
			if (!signal?.aborted) pending = { id: event.toolCallId, entryId: entry.id, command, before, signal };
		} catch {
			// An unavailable snapshot is not evidence; don't block the user's command.
		}
	});

	pi.on("tool_result", (event, ctx) => {
		if (event.parentToolCallId || event.toolName !== "bash" || pending?.id !== event.toolCallId) return;
		// input is the executed input, including changes by later tool_call handlers.
		pending.succeeded =
			!ctx.signal?.aborted && event.isError === false &&
			checkCommand(event.input.command) === pending.command && exitedZero(event.structuredContent);
	});

	pi.on("tool_execution_end", async (event, ctx) => {
		if (event.parentToolCallId || event.toolName !== "bash" || pending?.id !== event.toolCallId) return;
		const { before, entryId, command, signal, succeeded } = pending;
		pending = undefined;
		const sameContext = () => !signal?.aborted && !ctx.signal?.aborted && ctx.sessionManager.getLeafId() === entryId;
		if (
			!succeeded || event.isError !== false || !Number.isFinite(event.durationMs) ||
			!exitedZero(event.result?.structuredContent) || !sameContext()
		) return;
		try {
			const after = await new Jj(pi, workspace, ctx.cwd, signal).snapshot(true);
			if (before.commitId !== after.commitId || before.treeId !== after.treeId || !sameContext()) return;
		} catch {
			// Workspace drift, aborts, and snapshot failures never produce a milestone.
			return;
		}
		const milestone = { purpose: "verified", command } as const;
		if (saveMilestone(pi, ctx, before, milestone)?.created && ctx.hasUI)
			ctx.ui.notify(`JJ checkpoint: ${milestoneLabel(milestone)}`, "info");
	});
}
