import { fullId } from "./workspace.js";

import type { Checkpoint } from "./types.js";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

export const customType = "jj-checkpoint";

export function valid(value: unknown): value is Checkpoint {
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
export function checkpointEntries(entries: SessionEntry[], path: SessionEntry[]) {
	const points = new Map<string, { point: Checkpoint; timestamp: string }>();
	for (const entry of entries) {
		if (entry.type !== "custom" || entry.customType !== customType || !valid(entry.data)) continue;
		const record = { point: entry.data, timestamp: entry.timestamp };
		points.set(entry.id, record);
		if (entry.data.kind === "turn" && entry.data.entryId) {
			points.set(entry.data.entryId, record);
			for (const id of entry.data.toolResultEntryIds ?? []) points.set(id, record);
		}
	}
	const result: { point: Checkpoint; timestamp: string }[] = [];
	for (const entry of path) {
		const record = points.get(entry.id);
		if (record && result.at(-1) !== record) result.push(record);
	}
	return result;
}

export function history(entries: SessionEntry[], path: SessionEntry[]) {
	return checkpointEntries(entries, path).map(({ point }) => point);
}
