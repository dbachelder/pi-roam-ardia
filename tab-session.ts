// A warm command session on one tab: opened at its first use, and again after it ended (Ardia quit, ssh dropped).

import { ArdiaError } from "./link.ts";
import type { CommandSession, Machine } from "./machine.ts";

/** How long a sleeping tab may take to load. */
const WAKE_MS = 30_000;

export class TabSession {
	readonly #machine: Machine;
	readonly #tab: string;
	readonly #name: string;
	readonly #idleMs: number;
	readonly #busy: () => boolean;
	#session: Promise<CommandSession> | undefined;
	/** The end of the session before: Ardia refuses another by its name until then. */
	#ending: Promise<unknown> = Promise.resolve();
	#idle: NodeJS.Timeout | undefined;
	#closed = false;

	/** Unused for `idleMs`, and not `busy`, it lets go of the machine; the next use connects again. */
	constructor(machine: Machine, tab: string, name: string, idleMs: number, busy: () => boolean) {
		this.#machine = machine;
		this.#tab = tab;
		this.#name = name;
		this.#idleMs = idleMs;
		this.#busy = busy;
	}

	async get(): Promise<CommandSession> {
		this.#rest();
		const kept = await this.#session?.catch(() => undefined);
		if (kept && !kept.ended) return kept;
		if (this.#closed) throw new ArdiaError("This tab is no longer shared.");
		const opening = this.#open();
		this.#session = opening;
		opening.catch(() => {
			if (this.#session === opening) this.#session = undefined;
		});
		return opening;
	}

	#rest(): void {
		clearTimeout(this.#idle);
		if (this.#closed) return;
		this.#idle = setTimeout(() => (this.#busy() ? this.#rest() : void this.end()), this.#idleMs).unref();
	}

	async #open(): Promise<CommandSession> {
		await this.#ending;
		const session = await this.#machine.session(this.#name);
		try {
			await this.#select(session);
			return session;
		} catch (error) {
			await session.close();
			throw error;
		}
	}

	/** Points `session` at the tab, waking it first when Ardia let it sleep or hasn't loaded it since it started. */
	async #select(session: CommandSession): Promise<void> {
		const until = Date.now() + WAKE_MS;
		for (let woken = false; ; ) {
			try {
				await session.run(["tab", this.#tab]);
				return;
			} catch (error) {
				const { code } = error as ArdiaError;
				if (Date.now() > until || (code !== "tab_asleep" && !(woken && code === "timeout"))) throw error;
				if (!woken) await this.#machine.call("apply", { ops: [{ op: "tab.wake", tabs: [this.#tab] }] });
				woken = true;
				await new Promise((resolve) => setTimeout(resolve, 250));
			}
		}
	}

	/** Ends the session in Ardia; the next use opens another. */
	async end(): Promise<void> {
		clearTimeout(this.#idle);
		const session = this.#session;
		this.#session = undefined;
		if (!session) return void (await this.#ending);
		this.#ending = session.then(
			(open) => open.close(),
			() => {},
		);
		await this.#ending;
	}

	/** Ends it for good. */
	close(): Promise<void> {
		this.#closed = true;
		return this.end();
	}
}
