// Keeps the shared tabs of one Ardia loaded and, on macOS, drawing while they aren't in front. Ardia lets four sessions
// hold tabs at once, and `ardia browse` takes one for each of ours: so all shared tabs go in one hold of Pi's.

import type { Machine } from "./machine.ts";

/** Ardia's most; a hold nobody renews runs out by itself. */
export const HOLD_SECONDS = 300;

export class Holds {
	readonly #session: string;
	/** The tabs, each with when its hold runs out. */
	readonly #tabs = new Map<string, number>();
	#last: Promise<unknown> = Promise.resolve();

	/** `session` names the hold in Ardia, the same after a restart. */
	constructor(session: string) {
		this.#session = session;
	}

	hold(machine: Machine, tab: string): Promise<void> {
		this.#tabs.set(tab, Date.now() + HOLD_SECONDS * 1000);
		return this.#send(machine);
	}

	async release(machine: Machine, tab: string): Promise<void> {
		if (this.#tabs.delete(tab)) await this.#send(machine);
	}

	/** Each call replaces the whole list, so they go one after another. */
	#send(machine: Machine): Promise<void> {
		const sent = this.#last.then(async () => {
			for (const [tab, until] of this.#tabs) if (until < Date.now()) this.#tabs.delete(tab);
			const session = this.#session;
			if (this.#tabs.size === 0) return void (await machine.call("tabs.release", { session }));
			await machine
				.call("tabs.hold", { session, tabs: [...this.#tabs.keys()], seconds: HOLD_SECONDS, live: true })
				.catch((error: unknown) => {
					// Others hold all it allows: the tab works all the same, but may sleep, or stop drawing behind another.
					if (!/sessions can hold tabs/.test(String(error))) throw error;
				});
		});
		this.#last = sent.catch(() => {});
		return sent;
	}
}
