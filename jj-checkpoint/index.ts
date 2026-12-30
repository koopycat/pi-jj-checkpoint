import { candidateWorkspace, probeWorkspace, probeOutput } from "./workspace.js";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default async function checkpoint(pi: ExtensionAPI) {
	// Factories have no ctx.cwd. Pi runs this in the resource loader's cwd, also in SDK hosts.
	const cwd = await probeOutput(pi, "/bin/pwd", ["-P"]);
	if (!cwd) return;
	const candidate = await candidateWorkspace(cwd);
	if (!candidate) return;
	const workspace = await probeWorkspace(pi, candidate);
	if (!workspace) return;

	const { default: register } = await import("./runtime.js");
	register(pi, workspace);
}
