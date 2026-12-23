// The mouse and the wheel report faster than a page takes them, and Ardia drops a live view with more than 32 inputs
// waiting. So steps that follow each other closely go as one: the last place, and the wheel's turns added up.

import type { PaneInput } from "./contract.ts";

type Input = Extract<PaneInput, { type: "input_mouse" | "input_keyboard" }>;
type Mouse = Extract<PaneInput, { type: "input_mouse" }>;

const PACE_MS = 33;

export class Paced {
	readonly #send: (input: Input) => void;
	#waiting: Mouse | undefined;
	#timer: NodeJS.Timeout | undefined;
	#sent = 0;

	constructor(send: (input: Input) => void) {
		this.#send = send;
	}

	/** Sends `input`, or keeps a step a moment for the next one to join. The order stays. */
	push(input: Input): void {
		const merged = this.#waiting && merge(this.#waiting, input);
		if (merged) {
			this.#waiting = merged;
			return;
		}
		this.flush();
		if (input.type !== "input_mouse" || (input.eventType !== "mouseMoved" && input.eventType !== "mouseWheel")) {
			this.#send(input);
			return;
		}
		this.#waiting = input;
		const rest = this.#sent + PACE_MS - Date.now();
		if (rest <= 0) this.flush();
		else this.#timer = setTimeout(() => this.flush(), rest);
	}

	flush(): void {
		clearTimeout(this.#timer);
		const waiting = this.#waiting;
		if (!waiting) return;
		this.#waiting = undefined;
		this.#sent = Date.now();
		this.#send(waiting);
	}

	/** Drops what waits. */
	clear(): void {
		clearTimeout(this.#timer);
		this.#waiting = undefined;
	}
}

/** The one step that `before` and then `next` come to, if they do. */
function merge(before: Mouse, next: Input): Mouse | undefined {
	if (next.type !== "input_mouse" || next.modifiers !== before.modifiers) return undefined;
	if (next.eventType === "mouseMoved" && before.eventType === "mouseMoved" && next.button === before.button)
		return next;
	if (next.eventType !== "mouseWheel") return undefined;
	// The wheel says where the mouse is, too.
	if (before.eventType === "mouseMoved") return before.button === "none" ? next : undefined;
	return {
		...next,
		deltaX: (before.deltaX ?? 0) + (next.deltaX ?? 0),
		deltaY: (before.deltaY ?? 0) + (next.deltaY ?? 0),
	};
}
