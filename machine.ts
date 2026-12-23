// Ardia on one machine, through its own `ardia` command: run through `Link`. Ardia admits that command as the person
// at the machine (macOS checks its signature), so nothing has to be turned on or approved there, and no DevTools port
// or relay is opened.

import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import type { Place, ProfileTabs, TabIcon } from "./contract.ts";
import { ArdiaError, type Link, type Program } from "./link.ts";

const TIMEOUT_MS = 20_000;
/** The largest page icon passed on, in base64 characters. */
const ICON_LIMIT = 64 * 1024;
/** Ardia admits eight connections at once, everyone's counted, and turns the next away before it reads a word. */
const FULL = /Too many programs are connected|ArdiaControl\.sock: Connection reset by peer/;
const FULL_WAIT_MS = 5000;
/** Non-interactive shells often lack the folder the command installs into. */
const PATH_LINE = `PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"`;

/** The `ardia` command's JSON answer (`{success, data, error, code}`), its data or a thrown `ArdiaError`. */
function answerOf(text: string): unknown {
	let answer: { success?: boolean; data?: unknown; error?: string; code?: string };
	try {
		answer = JSON.parse(text);
	} catch {
		throw new ArdiaError("Ardia's answer could not be read.");
	}
	if (answer.success === false) throw new ArdiaError(answer.error ?? "Ardia refused.", answer.code);
	return answer.data;
}

export class Machine {
	/** Which one, as the pane names it. */
	readonly at: Place;
	readonly #link: Link;
	readonly #cli: string;

	/** `cli` is the command's name or path there. */
	constructor(at: Place, link: Link, cli = "ardia") {
		this.at = at;
		this.#link = link;
		this.#cli = cli;
	}

	/** Runs `script` on `input` to its end; its stdout. The words may hold page data or a token: no error repeats them. */
	async shell(script: string, words: readonly string[] = [], timeout = TIMEOUT_MS, input = ""): Promise<string> {
		const { code, out, err } = await this.#link.run(["sh", "-c", script, "sh", ...words], input, timeout);
		if (code !== 0) throw this.#failure(code, `${err}\n${out}`);
		return out;
	}

	#failure(code: number | null, text: string): ArdiaError {
		if (code === null) return new ArdiaError("Ardia did not answer in time.", "timeout");
		if (code === 127) return new ArdiaError("The ardia command is not installed on that machine.", "no_command");
		if (code === 255 && this.at.startsWith("ssh:"))
			return new ArdiaError(`ssh could not reach ${this.at.slice(4)}: ${lastLine(text)}`, "ssh");
		if (FULL.test(text))
			return new ArdiaError("Too many programs are connected to Ardia at once. Try again in a moment.", "full");
		return new ArdiaError(lastLine(text).replace(/^ardia call: /, "") || "Ardia failed on that machine.");
	}

	/** One method of Ardia's control socket. Turned away, it asks again for a while: that call was never read. */
	async call(method: string, params: Readonly<Record<string, unknown>>): Promise<unknown> {
		const script = `${PATH_LINE} exec "$@"`;
		const words = [this.#cli, "call", method, "--params", JSON.stringify(params), "--json"];
		for (const until = Date.now() + FULL_WAIT_MS; ; await sleep(200)) {
			try {
				return JSON.parse(await this.shell(script, words));
			} catch (error) {
				if (!(error instanceof ArdiaError) || error.code !== "full" || Date.now() > until) throw error;
			}
		}
	}

	/** Ardia's profiles in its own order, each with its open web pages. Ardia itself leaves private windows out. */
	async profiles(): Promise<ProfileTabs[]> {
		const [profiles, tabs] = (await Promise.all([this.call("profiles.list", {}), this.call("tabs.list", {})])) as [
			{ id: string; name: string; color?: string | null; default?: boolean }[],
			{
				id: string;
				profile: string;
				url?: string;
				title?: string;
				customTitle?: string | null;
				lastActiveAt?: number;
			}[],
		];
		const pages = tabs
			.filter((tab) => /^https?:/.test(tab.url ?? ""))
			.sort((a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0));
		return profiles.map(({ id, name, color, default: isDefault }) => ({
			id,
			name,
			color: color ?? "",
			isDefault: isDefault === true,
			tabs: pages
				.filter((tab) => tab.profile === id)
				.map((tab) => ({ id: tab.id, title: tab.customTitle || tab.title || tab.url!, url: tab.url! })),
		}));
	}

	/** The open tabs' icons, from what Ardia keeps: nothing is asked of the sites. */
	async icons(): Promise<TabIcon[]> {
		const pages = new Map<string, string[]>();
		for (const { id: profile, tabs } of await this.profiles())
			for (const { id, url } of tabs) {
				const params = JSON.stringify({ url, profile });
				pages.set(params, [...(pages.get(params) ?? []), id]);
			}
		if (pages.size === 0) return [];
		const asked = [...pages.keys()];
		// One command per page, three at a time: each takes one of the few connections Ardia admits. Each writes a file, so answers never mix.
		const one = `n="\${2%% *}"; "$0" call favicons.get --params "\${2#* }" --json > "$1/$n" 2>/dev/null || rm -f "$1/$n"`;
		const script = `${PATH_LINE}; d=$(mktemp -d) || exit 1; trap 'rm -rf "$d"' EXIT
xargs -0 -n 1 -P 3 sh -c '${one}' "$1" "$d"
cd "$d" && for n in *; do [ -s "$n" ] && { printf '%s ' "$n"; tr -d '\\n' < "$n"; echo; }; done; exit 0`;
		const input = asked.map((params, index) => `${index} ${params}\0`).join("");
		const icons = new Map<string, string[]>();
		for (const line of (await this.shell(script, [this.#cli], 60_000, input)).split("\n").filter(Boolean)) {
			const space = line.indexOf(" ");
			const { mime, data } = JSON.parse(line.slice(space)) as { mime?: string | null; data?: string | null };
			if (!data || data.length > ICON_LIMIT || !/^image\/[a-z0-9.+-]+$/.test(mime ?? "")) continue;
			const icon = `data:${mime};base64,${data}`;
			icons.set(icon, [...(icons.get(icon) ?? []), ...pages.get(asked[Number(line.slice(0, space))]!)!]);
		}
		return [...icons].map(([icon, tabs]) => ({ icon, tabs }));
	}

	/** Opens `url` in a new tab of `profile` (the default one without it), in front so it can be drawn at once; its id. */
	async open(url: string, profile?: string): Promise<string> {
		const answer = (await this.call("apply", {
			ops: [{ op: "open", urls: [url], activate: true, ...(profile === undefined ? {} : { profile }) }],
		})) as { results?: { tabs?: string[] }[]; error?: { message?: string } };
		const tab = answer.results?.[0]?.tabs?.[0];
		if (tab === undefined) throw new ArdiaError(answer.error?.message ?? "Ardia opened no tab.");
		return tab;
	}

	/** A warm command session named `name`. */
	async session(name: string): Promise<CommandSession> {
		// The largest side of a frame; a frame is never larger than the page itself.
		const limits = "AGENT_BROWSER_STREAM_MAX_WIDTH=1920 AGENT_BROWSER_STREAM_MAX_HEIGHT=1920";
		// Ardia keeps a session, and its connection, for an hour after a Pi that ended without closing it: two minutes do.
		const idle = "AGENT_BROWSER_IDLE_TIMEOUT_MS=120000";
		const script = `${PATH_LINE} AGENT_BROWSER_STREAM_QUALITY=70 ${limits} ${idle} exec "$@"`;
		const words = ["sh", "-c", script, "sh", this.#cli, "browse", "--session", name, "stdio"];
		const session = new CommandSession((code, text) => this.#failure(code, text));
		await session.start(this.#link, words);
		return session;
	}

	/** See `Link.forward`. The port keeps its number: the live view checks the Host header against it. */
	forward(port: number): Promise<() => void> {
		return this.#link.forward(port);
	}
}

function lastLine(text: string): string {
	return text.trim().split("\n").at(-1)?.trim().slice(0, 300) ?? "";
}

/** A loopback port free here now. */
export async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as { port: number };
	await new Promise((resolve) => server.close(resolve));
	return port;
}

type Waiting = { readonly resolve: (data: unknown) => void; readonly reject: (error: Error) => void };
type Line = { id?: number; ok?: boolean; out?: string; error?: string; code?: string };

/** `ardia browse stdio`: commands of one Ardia session over one process, answered by id. */
export class CommandSession {
	readonly #failure: (code: number | null, text: string) => Error;
	readonly #waiting = new Map<number, Waiting>();
	readonly #decoder = new TextDecoder();
	#program: Program | undefined;
	#next = 0;
	#rest = "";
	/** What it said that is no answer: why it ended. */
	#said = "";
	#ended: Error | undefined;

	constructor(failure: (code: number | null, text: string) => Error) {
		this.#failure = failure;
	}

	async start(link: Link, words: readonly string[]): Promise<void> {
		this.#program = await link.start(words, {
			out: (bytes) => this.#read(this.#decoder.decode(bytes, { stream: true })),
			err: (bytes) => this.#say(new TextDecoder().decode(bytes)),
			end: (code) => {
				this.#say(this.#rest);
				this.#end(code === 0 ? new ArdiaError("Ardia ended the session.") : this.#failure(code, this.#said));
			},
		});
	}

	#say(text: string): void {
		this.#said = (this.#said + text).slice(-2000);
	}

	get ended(): boolean {
		return this.#ended !== undefined;
	}

	/** Runs one `ardia browse` command. `signal` cancels it in Ardia too. */
	async run(argv: readonly string[], signal?: AbortSignal, timeout = TIMEOUT_MS): Promise<unknown> {
		if (this.#ended) throw this.#ended;
		signal?.throwIfAborted();
		const id = ++this.#next;
		const cancel = () => {
			this.#write({ cancel: id });
			this.#waiting.get(id)?.reject(signal?.reason ?? new ArdiaError("Ardia did not answer in time.", "timeout"));
			this.#waiting.delete(id);
		};
		const timer = setTimeout(cancel, timeout);
		signal?.addEventListener("abort", cancel, { once: true });
		try {
			return await new Promise((resolve, reject) => {
				this.#waiting.set(id, { resolve, reject });
				this.#write({ id, argv, json: true });
			});
		} finally {
			clearTimeout(timer);
			signal?.removeEventListener("abort", cancel);
		}
	}

	/** Ends the session in Ardia too, which `kill` alone does not; its tab stays open. */
	async close(): Promise<void> {
		await this.run(["close"], undefined, 3000).catch(() => {});
		this.kill();
	}

	kill(): void {
		this.#program?.kill();
	}

	#write(message: unknown): void {
		this.#program?.write(`${JSON.stringify(message)}\n`);
	}

	#read(text: string): void {
		const lines = (this.#rest + text).split("\n");
		this.#rest = lines.pop()!;
		for (const line of lines) {
			let answer: Line;
			try {
				answer = JSON.parse(line);
			} catch {
				this.#say(`${line}\n`);
				continue;
			}
			const waiting = answer.id === undefined ? undefined : this.#waiting.get(answer.id);
			if (waiting === undefined) continue;
			this.#waiting.delete(answer.id!);
			try {
				if (answer.out) waiting.resolve(answerOf(answer.out));
				else throw new ArdiaError(answer.error ?? "Ardia refused.", answer.code);
			} catch (error) {
				waiting.reject(error as Error);
			}
		}
	}

	#end(error: Error): void {
		if (this.#ended) return;
		this.#ended = error;
		for (const { reject } of this.#waiting.values()) reject(error);
		this.#waiting.clear();
	}
}
