export interface Snapshot {
	root: string;
	workspace: string;
	commitId: string;
	treeId: string;
}

export interface Checkpoint extends Snapshot {
	version: 2;
	kind: "baseline" | "turn" | "manual";
	entryId: string | null;
	toolResultEntryIds?: string[];
	name?: string;
}
