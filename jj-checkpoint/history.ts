import { fullId } from "./jj.js";

import type { Checkpoint } from "./types.js";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

export const customType = "jj-checkpoint";

function valid(value: unknown): value is Checkpoint {
	const p = value as Partial<Checkpoint> | null;
	return (
		p?.version === 2 &&
		fullId(p.commitId) &&
		fullId(p.treeId) &&
		typeof p.root === "string" &&
		typeof p.workspace === "string" &&
		(p.entryId === null || typeof p.entryId === "string") &&
		(p.kind === "baseline" ||
			(p.kind === "manual" && typeof p.name === "string") ||
			(p.kind === "turn" &&
				typeof p.entryId === "string" &&
				Array.isArray(p.toolResultEntryIds) &&
				p.toolResultEntryIds.every((id) => typeof id === "string")))
	);
}

// A turn's custom entry follows the messages it describes. Index those exact
// messages too, but never project a later manual/baseline onto its parent.
export function history(entries: SessionEntry[], path: SessionEntry[]) {
	const points = new Map<string, Checkpoint>();
	for (const entry of entries) {
		if (entry.type !== "custom" || entry.customType !== customType || !valid(entry.data)) continue;
		const point = entry.data;
		points.set(entry.id, point);
		if (point.kind === "turn" && point.entryId) {
			points.set(point.entryId, point);
			for (const id of point.toolResultEntryIds ?? []) points.set(id, point);
		}
	}
	const result: Checkpoint[] = [];
	for (const entry of path) {
		const point = points.get(entry.id);
		if (point && result.at(-1) !== point) result.push(point);
	}
	return result;
}
