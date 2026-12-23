// Which session shares which tab, kept in the plugin's data folder so a restart of the server picks them up again.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { MachineHost } from "@earendil-works/pi-roam/v1/server/environments";
import type { PaneState, Place } from "./contract.ts";
import { Holds } from "./holds.ts";
import { ArdiaError, here, type Link, overSsh, throughRoam } from "./link.ts";
import { Machine } from "./machine.ts";
import { SharedTab } from "./shared-tab.ts";

type Kept = { hosts: Place[]; shares: Record<string, { at: Place; tab: string }> };

/** Pi Roam's machine `at` as `session` reaches it; "here" for the one Pi runs on. */
export type Reach = (session: SessionId, at: Place) => Promise<MachineHost | "here">;

export class Shares {
	readonly #folder: string;
	readonly #reach: Reach;
	readonly #cli: string | undefined;
	readonly #holds = new Map<Place, Holds>();
	readonly #tabs = new Map<SessionId, SharedTab>();
	readonly #watchers = new Map<SessionId, Set<() => void>>();
	#kept: Kept = { hosts: [], shares: {} };

	/** `cli` replaces the `ardia` command on every machine (a test's). */
	constructor(folder: string, reach: Reach, cli?: string) {
		this.#folder = folder;
		this.#reach = reach;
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

	machine(session: SessionId, at: Place): Machine {
		if (at.startsWith("ssh:")) return new Machine(at, overSsh(at.slice(4)), this.#cli);
		// Asked at each use: a machine's connection is only good until it drops.
		const link = async (): Promise<Link> => {
			const host = await this.#reach(session, at);
			return host === "here" ? here : throughRoam(host);
		};
		return new Machine(
			at,
			{
				run: async (...args) => (await link()).run(...args),
				start: async (...args) => (await link()).start(...args),
				forward: async (...args) => (await link()).forward(...args),
			},
			this.#cli,
		);
	}

	#tab(session: SessionId, machine: Machine, id: string): SharedTab {
		// Its folder tells this Pi from another one that shares tabs of the same Ardia.
		const holds = this.#holds.get(machine.at) ?? new Holds(`roam-${digest(`${hostname()} ${this.#folder}`)}`);
		this.#holds.set(machine.at, holds);
		return new SharedTab(machine, id, nameOf(session, id), holds);
	}

	/** The session's tab, none when it shares none. */
	find(session: SessionId): SharedTab | undefined {
		const live = this.#tabs.get(session);
		const kept = this.#kept.shares[session];
		if (live || !kept) return live;
		const tab = this.#tab(session, this.machine(session, kept.at), kept.tab);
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

	async bind(session: SessionId, at: Place, open: { tab: string } | { url: string; profile?: string }): Promise<void> {
		const machine = this.machine(session, at);
		const id = "tab" in open ? open.tab : await machine.open(open.url, open.profile);
		const old = this.find(session);
		if (old?.id === id && old.machine.at === at) return;
		const tab = this.#tab(session, machine, id);
		try {
			await tab.connect();
		} catch (error) {
			// The tab shared until now stays.
			await tab.close();
			throw error;
		}
		// A person who has control keeps it: another tab is no "go on" for the agent.
		if (old?.tab.control === "you") tab.take();
		this.#tabs.set(session, tab);
		this.#kept.shares[session] = { at, tab: id };
		if (at.startsWith("ssh:") && !this.#kept.hosts.includes(at)) this.#kept.hosts.push(at);
		this.#save();
		this.#changed(session);
		await old?.close();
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

	forgetHost(session: SessionId, at: Place): void {
		this.#kept.hosts = this.#kept.hosts.filter((kept) => kept !== at);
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

/** The command session's name in Ardia: short, the same after a restart, another for each tab. */
function nameOf(session: SessionId, tab: string): string {
	return `roam-${digest(`${session} ${tab}`)}`;
}

function digest(text: string): string {
	return createHash("sha256").update(text).digest("hex").slice(0, 12);
}
