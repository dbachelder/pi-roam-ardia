// Which session shares which tab, kept in the plugin's data folder so a restart of the server picks them up again.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { PaneState, TabRow } from "./contract.ts";
import { ArdiaError, Machine } from "./machine.ts";
import { SharedTab } from "./shared-tab.ts";

type Kept = { hosts: string[]; shares: Record<string, { host: string; tab: string }> };

export class Shares {
	readonly #folder: string;
	readonly #cli: string | undefined;
	readonly #tabs = new Map<SessionId, SharedTab>();
	readonly #watchers = new Map<SessionId, Set<() => void>>();
	#kept: Kept = { hosts: [], shares: {} };

	/** `cli` replaces the `ardia` command on every machine (a test's). */
	constructor(folder: string, cli?: string) {
		this.#folder = folder;
		this.#cli = cli;
		mkdirSync(folder, { recursive: true, mode: 0o700 });
		try {
			this.#kept = { ...this.#kept, ...JSON.parse(readFileSync(join(folder, "shares.json"), "utf8")) };
		} catch {
			// None kept yet.
		}
	}

	#save(): void {
		const file = join(this.#folder, "shares.json");
		writeFileSync(`${file}.new`, JSON.stringify(this.#kept), { mode: 0o600 });
		renameSync(`${file}.new`, file);
	}

	#changed(session: SessionId): void {
		for (const watcher of this.#watchers.get(session) ?? []) watcher();
	}

	machine(host: string): Machine {
		return new Machine(host, this.#cli);
	}

	tabs(host: string): Promise<TabRow[]> {
		return this.machine(host).tabs();
	}

	/** The session's tab, none when it shares none. */
	find(session: SessionId): SharedTab | undefined {
		const live = this.#tabs.get(session);
		const kept = this.#kept.shares[session];
		if (live || !kept) return live;
		const tab = new SharedTab(this.machine(kept.host), kept.tab, nameOf(session));
		this.#tabs.set(session, tab);
		return tab;
	}

	get(session: SessionId): SharedTab {
		const tab = this.find(session);
		if (!tab)
			throw new ArdiaError(
				"No Ardia tab is shared with this session. Ask the person to pick one: + beside the chat, then Ardia tab.",
				"unshared",
			);
		return tab;
	}

	async bind(session: SessionId, host: string, open: { tab: string } | { url: string }): Promise<void> {
		const machine = this.machine(host);
		const id = "tab" in open ? open.tab : await machine.open(open.url);
		await this.unbind(session);
		const tab = new SharedTab(machine, id, nameOf(session));
		try {
			await tab.connect();
		} catch (error) {
			await tab.close();
			throw error;
		}
		this.#tabs.set(session, tab);
		this.#kept.shares[session] = { host, tab: id };
		if (host !== "" && !this.#kept.hosts.includes(host)) this.#kept.hosts.push(host);
		this.#save();
		this.#changed(session);
	}

	async unbind(session: SessionId): Promise<void> {
		const tab = this.find(session);
		if (!tab) return;
		this.#tabs.delete(session);
		delete this.#kept.shares[session];
		this.#save();
		this.#changed(session);
		await tab.close();
	}

	forgetHost(session: SessionId, host: string): void {
		this.#kept.hosts = this.#kept.hosts.filter((kept) => kept !== host);
		this.#save();
		this.#changed(session);
	}

	state(session: SessionId): PaneState {
		return { hosts: this.#kept.hosts, tab: this.find(session)?.tab };
	}

	/** Calls `changed` when the session shares another tab or none, or the known machines change. */
	watch(session: SessionId, changed: () => void): () => void {
		const watchers = this.#watchers.get(session) ?? new Set();
		this.#watchers.set(session, watchers);
		watchers.add(changed);
		return () => {
			watchers.delete(changed);
			if (watchers.size === 0) this.#watchers.delete(session);
		};
	}

	/** Ends every connection; what is shared is kept. */
	async close(): Promise<void> {
		await Promise.all([...this.#tabs.values()].map((tab) => tab.close()));
		this.#tabs.clear();
	}
}

/** The command session's name in Ardia: short, and the same after a restart. */
function nameOf(session: SessionId): string {
	return `roam-${createHash("sha256").update(session).digest("hex").slice(0, 12)}`;
}
