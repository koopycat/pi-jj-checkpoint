/**
 * JJ Checkpoint Extension
 *
 * Captures jj operation log checkpoints at each turn so /fork and /tree can restore code state.
 * Supports feature workflow: /jj-start <name> → work → /jj-done (squash + clean description).
 *
 * Uses jj's native operation log — no stashes, no extra changes, no bookmarks.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const CUSTOM_TYPE = "jj-checkpoint";
const FEATURE_TYPE = "jj-feature";

interface CheckpointData {
	entryId: string;
	opId: string;
}

interface FeatureData {
	name: string;
}

export default function (pi: ExtensionAPI) {
	const checkpoints = new Map<string, string>();
	let currentEntryId: string | undefined;
	let isJjRepo = false;
	let activeFeature: string | undefined;

	async function checkJjRepo(): Promise<boolean> {
		if (isJjRepo) return true;
		try {
			await pi.exec("jj", ["root"]);
			isJjRepo = true;
			return true;
		} catch {
			return false;
		}
	}

	async function captureCheckpoint(): Promise<void> {
		if (!currentEntryId || !isJjRepo) return;

		const { stdout } = await pi.exec("jj", [
			"op",
			"log",
			"--limit",
			"1",
			"--no-graph",
			"--template",
			"id",
		]);
		const opId = stdout.trim();
		if (opId) {
			checkpoints.set(currentEntryId, opId);
			pi.appendEntry(CUSTOM_TYPE, { entryId: currentEntryId, opId });
		}
	}

	async function maybeRestore(entryId: string, ctx: any): Promise<void> {
		const opId = checkpoints.get(entryId);
		if (!opId || !ctx.hasUI) return;

		const choice = await ctx.ui.select("Restore code state?", [
			"Yes, restore repo to that point",
			"No, keep current code",
		]);

		if (choice?.startsWith("Yes")) {
			try {
				await pi.exec("jj", ["op", "restore", opId]);
				ctx.ui.notify("Repo restored to checkpoint", "info");
			} catch (err: any) {
				ctx.ui.notify(
					`Failed to restore: ${err?.message ?? String(err)}`,
					"error",
				);
			}
		}
	}

	// Detect jj repo at session start and restore persisted state
	pi.on("session_start", async (_event, ctx) => {
		isJjRepo = await checkJjRepo();

		for (const entry of ctx.sessionManager.getEntries()) {
			if (entry.type !== "custom") continue;
			if (entry.customType === CUSTOM_TYPE) {
				const data = entry.data as CheckpointData;
				if (data?.entryId && data?.opId) {
					checkpoints.set(data.entryId, data.opId);
				}
			} else if (entry.customType === FEATURE_TYPE) {
				const data = entry.data as FeatureData;
				if (data?.name) activeFeature = data.name;
			}
		}
	});

	// Track the current entry ID as the session evolves
	pi.on("agent_start", async (_event, ctx) => {
		const leaf = ctx.sessionManager.getLeafEntry();
		if (leaf) currentEntryId = leaf.id;
	});

	pi.on("tool_result", async (_event, ctx) => {
		const leaf = ctx.sessionManager.getLeafEntry();
		if (leaf) currentEntryId = leaf.id;
	});

	// After code changes this turn, append to the current change's description
	pi.on("turn_end", async (event) => {
		if (!isJjRepo || !currentEntryId) return;

		// Skip if no tools ran this turn
		if (!event.toolResults || event.toolResults.length === 0) return;

		// Check if there are actual working-copy changes
		try {
			const { stdout: diffOut } = await pi.exec("jj", ["diff", "--stat"]);
			const hasChanges = diffOut.trim().length > 0;
			if (!hasChanges) return;
		} catch {
			return;
		}

		// Get current description
		const { stdout: descOut } = await pi.exec("jj", [
			"log",
			"-r",
			"@",
			"--no-graph",
			"-T",
			"description",
		]);
		const currentDesc = descOut.trim();

		// Build appended description
		const turnLine = `pi turn ${event.turnIndex}`;

		// Skip if this turn is already recorded
		const descLines = currentDesc.split(/\r?\n/).map((l) => l.trim());
		if (descLines.includes(turnLine)) return;

		const newDesc =
			currentDesc && currentDesc !== "(no description set)"
				? `${currentDesc}\n\n${turnLine}`
				: turnLine;

		// Describe (append mode) — ignore failure (e.g., immutable commit)
		try {
			await pi.exec("jj", ["describe", "-m", newDesc]);
			await captureCheckpoint();
		} catch {
			// Silently skip if describe fails
		}
	});

	// Create a new empty change on top
	pi.registerCommand("jj-new", {
		description: "Create a new jj change (jj new)",
		handler: async (_args, ctx) => {
			if (!isJjRepo) {
				ctx.ui.notify("Not in a jj repo", "error");
				return;
			}
			try {
				await pi.exec("jj", ["new"]);
				ctx.ui.notify("Created new change", "success");
			} catch (err: any) {
				ctx.ui.notify(
					`jj new failed: ${err?.message ?? String(err)}`,
					"error",
				);
			}
		},
	});

	// Start a feature — bookmark the current change
	pi.registerCommand("jj-start", {
		description: "Start a feature — bookmark the current change",
		handler: async (args, ctx) => {
			const name = args.trim();
			if (!name) {
				ctx.ui.notify("Usage: /jj-start <feature-name>", "error");
				return;
			}
			if (!isJjRepo) {
				ctx.ui.notify("Not in a jj repo", "error");
				return;
			}
			if (activeFeature) {
				const overwrite = await ctx.ui.confirm(
					"Active feature exists",
					`Already tracking "${activeFeature}". Overwrite?`,
				);
				if (!overwrite) return;
			}
			try {
				await pi.exec("jj", ["bookmark", "create", name]);
				activeFeature = name;
				pi.appendEntry(FEATURE_TYPE, { name });
				ctx.ui.notify(`Started feature: ${name}`, "success");
			} catch (err: any) {
				ctx.ui.notify(
					`Failed: ${err?.message ?? String(err)}`,
					"error",
				);
			}
		},
	});

	// Finish feature — squash changes and write clean description
	pi.registerCommand("jj-done", {
		description: "Finish feature — squash changes and write clean description",
		handler: async (_args, ctx) => {
			if (!isJjRepo) {
				ctx.ui.notify("Not in a jj repo", "error");
				return;
			}
			if (!activeFeature) {
				ctx.ui.notify(
					"No active feature. Start one with /jj-start <name>",
					"error",
				);
				return;
			}

			try {
				// Show the feature stack
				const { stdout: logOut } = await pi.exec("jj", [
					"log",
					"-r",
					`${activeFeature}::@`,
				]);
				ctx.ui.notify(`Feature stack:\n${logOut}`, "info");

				// Count changes in the feature range
				const { stdout: countOut } = await pi.exec("jj", [
					"log",
					"-r",
					`${activeFeature}::@`,
					"--no-graph",
					"-T",
					"change_id ++ \"\\n\"",
				]);
				const changeCount = countOut
					.trim()
					.split("\n")
					.filter(Boolean).length;
				const squashesNeeded = Math.max(0, changeCount - 1);

				if (squashesNeeded === 0) {
					ctx.ui.notify("Only one change — no squashing needed.", "info");
				} else {
					const ok = await ctx.ui.confirm(
						"Squash changes?",
						`Combine ${changeCount} changes into one?`,
					);
					if (!ok) return;

					// Squash down: move @ into @-, then abandon the empty shell
					for (let i = 0; i < squashesNeeded; i++) {
						await pi.exec("jj", ["squash", "--from", "@", "--into", "@-"]);
						try {
							await pi.exec("jj", ["abandon", "@"]);
						} catch {
							// harmless if jj already auto-abandoned the emptied commit
						}
					}
				}

				// Prompt for clean description
				const { stdout: descOut } = await pi.exec("jj", [
					"log",
					"-r",
					"@",
					"--no-graph",
					"-T",
					"description",
				]);
				const rawDesc = descOut.trim();

				const cleanDesc = await ctx.ui.input(
					"Clean description",
					rawDesc === "(no description set)" ? "" : rawDesc,
				);
				if (cleanDesc) {
					await pi.exec("jj", ["describe", "-m", cleanDesc]);
				}

				// Clean up bookmark
				await pi.exec("jj", ["bookmark", "delete", activeFeature]);
				activeFeature = undefined;
				ctx.ui.notify("Feature complete! Starting fresh change.", "success");

				// Fresh empty change for the next feature
				await pi.exec("jj", ["new"]);
			} catch (err: any) {
				ctx.ui.notify(
					`Failed: ${err?.message ?? String(err)}`,
					"error",
				);
			}
		},
	});

	// Offer to restore code state when forking
	pi.on("session_before_fork", async (event, ctx) => {
		await maybeRestore(event.entryId, ctx);
	});

	// Offer to restore code state when navigating tree
	pi.on("session_before_tree", async (event, ctx) => {
		const leafId = ctx.sessionManager.getLeafId();
		if (leafId) {
			await maybeRestore(leafId, ctx);
		}
	});

	// Reset per-prompt state
	pi.on("agent_end", async () => {
		// Keep checkpoints Map for fork/tree restore within the session;
		// only reset the transient current entry tracker.
		currentEntryId = undefined;
	});
}
