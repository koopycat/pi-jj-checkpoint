import { truncateToWidth } from "@earendil-works/pi-tui";

import { customType, workspaceCheckpoints } from "./history.js";

import type { Checkpoint, Milestone, Snapshot } from "./types.js";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const intentLabels = {
	before_refactor: "Before refactor",
	before_alternative: "Before alternative",
	implemented: "Implemented",
};

export function milestoneLabel(milestone: Milestone) {
	if (milestone.purpose === "verified") return `Passed: ${milestone.command}`;
	return truncateToWidth(`${intentLabels[milestone.purpose]}: ${milestone.label.replace(/\s+/gu, " ")}`, 36);
}

export function saveMilestone(pi: ExtensionAPI, ctx: ExtensionContext, snapshot: Snapshot, milestone: Milestone) {
	const sm = ctx.sessionManager;
	const path = sm.getBranch();
	const points = workspaceCheckpoints(path, snapshot).reverse();
	// Ordinary checkpoints on the same tree don't break consecutive milestones.
	const last = points.find(({ point }) => point.kind === "milestone" || point.treeId !== snapshot.treeId);
	if (last?.point.kind === "milestone" && last.point.treeId === snapshot.treeId) {
		const prior = last.point.milestone;
		if (milestone.purpose === "verified"
			? prior.purpose === "verified" && prior.command === milestone.command
			: prior.purpose === milestone.purpose && prior.label === milestone.label) {
			return { id: last.id, created: false };
		}
	}
	if (milestone.purpose === "implemented") {
		// Turn captures can already have this tree. Compare against the state before
		// the prompt or a later explicit checkpoint, not a routine turn or check.
		const user = path.findLastIndex((entry) => entry.type === "message" && entry.message.role === "user");
		const start = points.find(({ point, index }) =>
			index < user || point.kind === "baseline" || point.kind === "manual" ||
			(point.kind === "milestone" && point.milestone.purpose !== "verified"),
		);
		if (!start || start.point.treeId === snapshot.treeId) return;
	}
	const entryId = sm.getLeafId();
	const point: Checkpoint = { version: 2, ...snapshot, kind: "milestone", milestone, entryId };
	pi.appendEntry(customType, point);
	const leaf = sm.getLeafEntry();
	if (leaf?.type !== "custom" || leaf.customType !== customType || leaf.parentId !== entryId || leaf.data !== point)
		throw new Error("Could not verify the saved JJ milestone.");
	return { id: leaf.id, created: true };
}
