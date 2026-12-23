import { ardiaPlugin } from "./plugin.ts";

export const messages = ardiaPlugin.messages({
	en: {
		title: "Ardia tab",
		tools: "Ardia tools",
		note: "What the agent may do in the Ardia tab you share with its session. It never reaches your other tabs.",
		hidden: "Agents cannot use Ardia tabs.",
		denied: "Ardia tabs carry your sign-ins, so they work only in sessions nobody else is in.",
		problem: (reason: string) => reason,
		tool: (label: string) => label,
	},
});
