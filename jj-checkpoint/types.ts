export interface Snapshot {
	root: string;
	workspace: string;
	commitId: string;
	treeId: string;
}

export const intentPurposes = ["before_refactor", "before_alternative", "implemented"] as const;
export const verificationCommands = ["just check", "just test", "pnpm test", "pnpm lint", "pnpm typecheck", "pytest"] as const;
export type IntentPurpose = (typeof intentPurposes)[number];
export type VerificationCommand = (typeof verificationCommands)[number];
export type Milestone =
	| { purpose: IntentPurpose; label: string }
	| { purpose: "verified"; command: VerificationCommand };

interface CheckpointBase extends Snapshot {
	version: 2;
	entryId: string | null;
}

export interface OrdinaryCheckpoint extends CheckpointBase {
	kind: "baseline" | "turn" | "manual";
	toolResultEntryIds?: string[];
	name?: string;
}

export type Checkpoint = OrdinaryCheckpoint | (CheckpointBase & { kind: "milestone"; milestone: Milestone });

export function isIntentPurpose(value: unknown): value is IntentPurpose {
	return intentPurposes.some((purpose) => purpose === value);
}

export function isVerificationCommand(value: unknown): value is VerificationCommand {
	return verificationCommands.some((command) => command === value);
}

export function validName(name: unknown): name is string {
	return typeof name === "string" && !!name.trim() && Array.from(name).length <= 80 &&
		!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name);
}

export function validMilestone(value: unknown): value is Milestone {
	if (!value || typeof value !== "object" || !("purpose" in value)) return false;
	if (value.purpose === "verified") return "command" in value && isVerificationCommand(value.command);
	return isIntentPurpose(value.purpose) && "label" in value && validName(value.label);
}
