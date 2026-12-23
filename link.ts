// How the plugin runs programs where Ardia is: here, on one of Pi Roam's machines through the connection Pi Roam keeps
// to it, or over the system's `ssh`.

import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { connect, createServer, type Server, type Socket } from "node:net";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { MachineHost } from "@earendil-works/pi-roam/v1/server/environments";

export class ArdiaError extends Error {
	readonly code: string;
	constructor(message: string, code = "failed") {
		super(message);
		this.code = code;
	}
}

/** Why nothing runs on one of Pi Roam's machines now: its connection's own words are for logs. */
export function unreached({ message }: { message: string }): ArdiaError {
	if (message.includes("machineOffline"))
		return new ArdiaError("That machine is offline. It may be off or asleep.", "offline");
	return new ArdiaError(`That machine can't be reached now. ${message}`, "unreached");
}

/** What a program says: its output, its errors where they come apart, and its end (`null`: killed or cut off). */
export type ProgramEvents = {
	readonly out: (bytes: Uint8Array) => void;
	readonly err: (bytes: Uint8Array) => void;
	readonly end: (code: number | null) => void;
};
export type Program = { write(data: string | Uint8Array): void; kill(): void };
export type Ran = { readonly code: number | null; readonly out: string; readonly err: string };

/** `words` are a program and its arguments, passed as they are, through no shell of ours. */
export type Link = {
	/** Runs a program on `input` to its end. */
	run(words: readonly string[], input: string, timeout: number): Promise<Ran>;
	/** Starts a program to talk with. */
	start(words: readonly string[], events: ProgramEvents): Promise<Program>;
	/** Makes that machine's loopback `port` this one's too, under the same number; answers what ends it. */
	forward(port: number): Promise<() => void>;
};

const OUTPUT_LIMIT = 32 * 1024 * 1024;

/** Runs programs here; `through` turns their words into those of a local program (`ssh`). */
function spawning(through: (words: readonly string[]) => readonly string[]): Omit<Link, "forward"> {
	const child = (words: readonly string[]) => {
		const [program, ...args] = through(words);
		return spawn(program!, args, { stdio: ["pipe", "pipe", "pipe"] });
	};
	return {
		run: async (words, input, timeout) => {
			const running = child(words);
			// A program that ends without reading its input is told by its exit code.
			running.stdin.on("error", () => {}).end(input);
			const timer = setTimeout(() => running.kill(), timeout);
			let out = "";
			let err = "";
			running.stdout.setEncoding("utf8").on("data", (text: string) => {
				out += text;
				if (out.length > OUTPUT_LIMIT) running.kill();
			});
			running.stderr.setEncoding("utf8").on("data", (text: string) => {
				if (err.length < 2000) err += text;
			});
			try {
				const [code] = (await once(running, "close")) as [number | null];
				return { code, out, err };
			} finally {
				clearTimeout(timer);
			}
		},
		start: async (words, { out, err, end }) => {
			const running = child(words);
			running.stdout.on("data", out);
			running.stderr.on("data", err);
			// A write after its end: its end says why.
			running.stdin.on("error", () => {});
			running.once("error", () => end(null)).once("close", end);
			return {
				write: (data) => void running.stdin.write(data),
				kill: () => {
					running.stdin.end();
					running.kill();
				},
			};
		},
	};
}

/** This machine. */
export const here: Link = { ...spawning((words) => words), forward: async () => () => {} };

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

function quote(word: string): string {
	return `'${word.replaceAll("'", `'\\''`)}'`;
}

/** Another machine, through the system's `ssh`. */
export function overSsh(host: string): Link {
	return {
		...spawning((words) => ["ssh", ...SSH_OPTIONS, "--", host, words.map(quote).join(" ")]),
		forward: async (port) => {
			const forward = `127.0.0.1:${port}:127.0.0.1:${port}`;
			const child = spawn("ssh", [...SSH_OPTIONS, "-N", "-L", forward, "--", host], { stdio: "ignore" });
			await listening(port, child);
			return () => void child.kill();
		},
	};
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

/** Said by a program in a terminal once the terminal passes every byte as it is; what comes before it is dropped. */
const RAW = 1;
const RAW_LINE = "stty raw -echo && printf '\\001'";
/** A raw terminal to a loopback port: bash is there on macOS and Linux alike, a netcat isn't. */
const TUNNEL = `exec 3<>"/dev/tcp/127.0.0.1/$1" || exit 1; ${RAW_LINE}; (cat <&3; kill $$) & exec cat >&3`;

/**
 * One of Pi Roam's machines. Its connection gives commands, files and terminals, and no other two-way program: one to
 * talk with, and a connection to a port, each run in a terminal set to raw. `host` is
 * only good until its connection drops: a link is for one use.
 */
export function throughRoam({ env, home, terminals }: MachineHost): Link & {
	/** `address`: where it listens here, for a test whose other machine is this one. */
	forward(port: number, address?: string): Promise<() => void>;
} {
	const start: Link["start"] = async (words, { out, end }) => {
		if (!terminals) throw new ArdiaError("That machine can't run programs to talk with.", "no_terminals");
		let raw = false;
		const { promise: isRaw, resolve: ready } = Promise.withResolvers<void>();
		const terminal = await terminals
			.open({
				cwd: home,
				argv: words,
				env: { TERM: "dumb" },
				cols: 80,
				rows: 24,
				onData: (bytes) => {
					if (raw) return out(bytes);
					const at = bytes.indexOf(RAW);
					if (at < 0) return;
					raw = true;
					ready();
					if (at + 1 < bytes.length) out(bytes.subarray(at + 1));
				},
			})
			.catch((error: Error) => {
				throw unreached(error);
			});
		const ended = terminal.exited.catch(() => null);
		void ended.then(end);
		await Promise.race([isRaw, ended]);
		return { write: (data) => terminal.write(data), kill: () => terminal.close() };
	};
	return {
		run: async (words, input, timeout) => {
			const context = withAbortSignal(AbortSignal.timeout(timeout), BACKGROUND_CONTEXT);
			const texts = { stdout: "", stderr: "" };
			let file: string | undefined;
			try {
				if (input) {
					const made = await env.createTempFile({ prefix: "ardia-" }, context);
					if (!made.ok) throw unreached(made.error);
					file = made.value;
					const written = await env.writeFile(file, input, context);
					if (!written.ok) throw unreached(written.error);
				}
				const ran = await env.exec(
					file ? ["sh", "-c", 'f="$1"; shift; exec "$@" < "$f"', "sh", file, ...words] : words,
					{
						cwd: home,
						onOutput: (text, _context, { stream }) => {
							if (texts[stream].length < OUTPUT_LIMIT) texts[stream] += text;
						},
					},
					context,
				);
				if (!ran.ok && ran.error.code !== "aborted") throw unreached(ran.error);
				return { code: ran.ok ? ran.value.exitCode : null, out: texts.stdout, err: texts.stderr };
			} finally {
				if (file) await env.remove(file, { force: true }, BACKGROUND_CONTEXT);
			}
		},
		start: (words, events) => start(["sh", "-c", `${RAW_LINE}; exec "$@"`, "sh", ...words], events),
		forward: async (port: number, address?: string) => {
			const sockets = new Set<Socket>();
			const server: Server = createServer((socket) => {
				sockets.add(socket);
				const early: Uint8Array[] = [];
				let program: Program | undefined;
				socket.on("data", (bytes) => (program ? program.write(bytes) : early.push(bytes)));
				socket.on("error", () => {});
				socket.once("close", () => {
					sockets.delete(socket);
					program?.kill();
				});
				start(["bash", "-c", TUNNEL, "bash", String(port)], {
					out: (bytes) => void socket.write(bytes),
					err: () => {},
					end: () => socket.destroy(),
				}).then(
					(started) => {
						if (socket.destroyed) return started.kill();
						for (const bytes of early) started.write(bytes);
						program = started;
					},
					() => socket.destroy(),
				);
			});
			await new Promise<void>((resolve, reject) => {
				server.once("error", reject).listen(port, address ?? "127.0.0.1", resolve);
			});
			return () => {
				server.close();
				for (const socket of sockets) socket.destroy();
			};
		},
	};
}
