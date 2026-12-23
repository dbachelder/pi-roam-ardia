// Ardia on one machine, through its own `ardia` command: run here, or over ssh. Ardia admits that command as the person
// at the machine (macOS checks its signature), so nothing has to be turned on or approved there, and no DevTools port
// or relay is opened.

import { type ChildProcess, type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { connect, createServer } from "node:net";
import type { ProfileTabs, TabIcon } from "./contract.ts";

const TIMEOUT_MS = 20_000;
/** The largest page icon passed on, in base64 characters. */
const ICON_LIMIT = 64 * 1024;
const OUTPUT_LIMIT = 32 * 1024 * 1024;
/** Non-interactive shells often lack the folder the command installs into. */
const PATH_LINE = `PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"`;

export class ArdiaError extends Error {
	readonly code: string;
	constructor(message: string, code = "failed") {
		super(message);
		this.code = code;
	}
}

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

function quote(word: string): string {
	return `'${word.replaceAll("'", `'\\''`)}'`;
}

export class Machine {
	readonly host: string;
	readonly #cli: string;

	/** `host` "" is this machine; `cli` is the command's name or path there. */
	constructor(host: string, cli = "ardia") {
		this.host = host;
		this.#cli = cli;
	}

	get name(): string {
		return this.host === "" ? "this machine" : this.host;
	}

	/** Program and arguments that run shell `script` on the machine, `words` as its `$@`. */
	#command(script: string, words: readonly string[]): [string, string[]] {
		if (this.host === "") return ["sh", ["-c", script, "sh", ...words]];
		return ["ssh", [...SSH_OPTIONS, "--", this.host, ["sh", "-c", script, "sh", ...words].map(quote).join(" ")]];
	}

	/** Runs `script` on `input` to its end; its stdout. The words may hold page data or a token: no error repeats them. */
	async shell(script: string, words: readonly string[] = [], timeout = TIMEOUT_MS, input = ""): Promise<string> {
		const [program, args] = this.#command(script, words);
		const child = spawn(program, args, { stdio: ["pipe", "pipe", "pipe"] });
		// A command that ends without reading its input is told by its exit code.
		child.stdin.on("error", () => {}).end(input);
		const timer = setTimeout(() => child.kill(), timeout);
		let out = "";
		let err = "";
		child.stdout.setEncoding("utf8").on("data", (text: string) => {
			out += text;
			if (out.length > OUTPUT_LIMIT) child.kill();
		});
		child.stderr.setEncoding("utf8").on("data", (text: string) => {
			if (err.length < 2000) err += text;
		});
		const code = await new Promise<number | null>((resolve, reject) => {
			child.once("error", () => reject(new ArdiaError(`${program} could not be started.`)));
			child.once("close", resolve);
		}).finally(() => clearTimeout(timer));
		if (code !== 0) throw this.#failure(code, `${err}\n${out}`);
		return out;
	}

	#failure(code: number | null, text: string): ArdiaError {
		if (code === null) return new ArdiaError(`Ardia on ${this.name} did not answer in time.`, "timeout");
		if (code === 127) return new ArdiaError(`The ardia command is not installed on ${this.name}.`, "no_command");
		if (code === 255 && this.host !== "")
			return new ArdiaError(`ssh could not reach ${this.host}: ${lastLine(text)}`, "ssh");
		return new ArdiaError(lastLine(text).replace(/^ardia call: /, "") || `Ardia on ${this.name} failed.`);
	}

	/** One method of Ardia's control socket. */
	async call(method: string, params: Readonly<Record<string, unknown>>): Promise<unknown> {
		const script = `${PATH_LINE} exec "$@"`;
		const out = await this.shell(script, [this.#cli, "call", method, "--params", JSON.stringify(params), "--json"]);
		return JSON.parse(out);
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
		// One command per page, several at a time over the one connection. Each writes a file, so answers never mix.
		const one = `n="\${2%% *}"; "$0" call favicons.get --params "\${2#* }" --json > "$1/$n" 2>/dev/null || rm -f "$1/$n"`;
		const script = `${PATH_LINE}; d=$(mktemp -d) || exit 1; trap 'rm -rf "$d"' EXIT
xargs -0 -n 1 -P 8 sh -c '${one}' "$1" "$d"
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
	session(name: string): CommandSession {
		const words = [this.#cli, "browse", "--session", name, "stdio"];
		// The largest side of a frame; a frame is never larger than the page itself.
		const limits = "AGENT_BROWSER_STREAM_MAX_WIDTH=1920 AGENT_BROWSER_STREAM_MAX_HEIGHT=1920";
		const [program, args] = this.#command(`${PATH_LINE} AGENT_BROWSER_STREAM_QUALITY=70 ${limits} exec "$@"`, words);
		return new CommandSession(spawn(program, args, { stdio: ["pipe", "pipe", "pipe"] }), (code, text) =>
			this.#failure(code, text),
		);
	}

	/**
	 * Makes the machine's loopback `port` this machine's too; what ends it. The port keeps its number: the live view
	 * checks the Host header against it.
	 */
	async forward(port: number): Promise<() => void> {
		if (this.host === "") return () => {};
		const forward = `127.0.0.1:${port}:127.0.0.1:${port}`;
		const child = spawn("ssh", [...SSH_OPTIONS, "-N", "-L", forward, "--", this.host], { stdio: "ignore" });
		await listening(port, child);
		return () => void child.kill();
	}
}

const SSH_OPTIONS = [
	"-T",
	"-o",
	"BatchMode=yes",
	"-o",
	"ConnectTimeout=10",
	"-o",
	"ServerAliveInterval=10",
	"-o",
	"ServerAliveCountMax=2",
	"-o",
	"ExitOnForwardFailure=yes",
];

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

/** Waits until something listens on `port`, or ssh gives up. */
async function listening(port: number, child: ChildProcess): Promise<void> {
	const failed = new Promise<never>((_, reject) => {
		child.once("error", reject);
		child.once("exit", () => reject(new ArdiaError("ssh could not carry the live view.", "ssh")));
	});
	failed.catch(() => {});
	const open = async () => {
		for (let tries = 0; tries < 100; tries++) {
			const up = await new Promise<boolean>((resolve) => {
				const socket = connect(port, "127.0.0.1", () => {
					socket.destroy();
					resolve(true);
				});
				socket.once("error", () => resolve(false));
			});
			if (up) return;
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		child.kill();
		throw new ArdiaError("ssh did not carry the live view in time.", "ssh");
	};
	await Promise.race([open(), failed]);
}

type Waiting = { readonly resolve: (data: unknown) => void; readonly reject: (error: Error) => void };
type Line = { id?: number; ok?: boolean; out?: string; error?: string; code?: string };

/** `ardia browse stdio`: commands of one Ardia session over one process, answered by id. */
export class CommandSession {
	readonly #child: ChildProcessWithoutNullStreams;
	readonly #waiting = new Map<number, Waiting>();
	#next = 0;
	#rest = "";
	#ended: Error | undefined;

	constructor(child: ChildProcessWithoutNullStreams, failure: (code: number | null, text: string) => Error) {
		this.#child = child;
		let err = "";
		child.stderr.setEncoding("utf8").on("data", (text: string) => {
			err = (err + text).slice(-2000);
		});
		child.stdout.setEncoding("utf8").on("data", (text: string) => this.#read(text));
		// A write after the process ended: its close says why.
		child.stdin.on("error", () => {});
		child.once("error", (error) => this.#end(error));
		child.once("close", (code) =>
			this.#end(code === 0 ? new ArdiaError("Ardia ended the session.") : failure(code, err)),
		);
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

	/** Ends the session; its tab stays open. */
	async close(): Promise<void> {
		await this.run(["close"], undefined, 3000).catch(() => {});
		this.kill();
	}

	kill(): void {
		this.#child.stdin.end();
		this.#child.kill();
	}

	#write(message: unknown): void {
		this.#child.stdin.write(`${JSON.stringify(message)}\n`);
	}

	#read(text: string): void {
		const lines = (this.#rest + text).split("\n");
		this.#rest = lines.pop()!;
		for (const line of lines) {
			let answer: Line;
			try {
				answer = JSON.parse(line);
			} catch {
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
