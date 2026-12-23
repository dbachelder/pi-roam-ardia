// One Ardia tab shared with one session: its live view, the person's input and the agent's commands. The tab is the
// person's own and stays open in Ardia whatever happens here. While `control` is "you" the agent's commands are refused,
// and one still running is cancelled and its answer dropped.

import type { PaneInput, PaneState, ToolName } from "./contract.ts";
import { cursorOf, cursorScript } from "./cursor.ts";
import { HOLD_SECONDS, type Holds } from "./holds.ts";
import { ArdiaError } from "./link.ts";
import { type CommandSession, freePort, type Machine } from "./machine.ts";

/** A pane looking at the tab. */
export type Viewer = {
	state(): void;
	/** One JPEG and the size of the page it shows, in CSS pixels. */
	frame(jpeg: Uint8Array, width: number, height: number): void;
};

type Tab = NonNullable<PaneState["tab"]>;
type View = { readonly socket: WebSocket; readonly end: () => void };
type Frame = { readonly jpeg: Uint8Array; readonly width: number; readonly height: number };

/** How long Ardia keeps a tab drawing in the background after we last asked (its limit), and when we ask again. */
const HOLD_AGAIN_MS = 120_000;
const TICK_MS = 1500;
/** How long an unused command session stays open. */
const IDLE_MS = 60_000;
/** How long a sleeping tab may take to load. */
const WAKE_MS = 30_000;
const LOAD_MS = 30_000;
const PAUSED = "The person has taken control of this tab. Wait until they hand it back; do not retry in a loop.";

export class SharedTab {
	readonly machine: Machine;
	readonly id: string;
	readonly #name: string;
	readonly #holds: Holds;
	readonly #viewers = new Set<Viewer>();
	#session: Promise<CommandSession> | undefined;
	#view: View | undefined;
	#starting: Promise<void> | undefined;
	#timer: NodeJS.Timeout | undefined;
	#idle: NodeJS.Timeout | undefined;
	/** The pastes and chords still on their way. */
	#typing: Promise<void> | undefined;
	/** Where the person last pointed, while the page is still to be asked about it. */
	#pointed: { x: number; y: number } | undefined;
	#asking = false;
	#held = 0;
	#agents = 0;
	#pause = new AbortController();
	#last: Frame | undefined;
	#closed = false;
	#tab: Tab;

	constructor(machine: Machine, id: string, name: string, holds: Holds) {
		this.machine = machine;
		this.id = id;
		this.#name = name;
		this.#holds = holds;
		this.#tab = { id, at: machine.at, title: "", url: "", control: "shared", agentBusy: false, view: "starting" };
	}

	get tab(): Tab {
		return this.#tab;
	}

	#set(change: Partial<Tab>): void {
		const next = { ...this.#tab, ...change };
		if (JSON.stringify(next) === JSON.stringify(this.#tab)) return;
		this.#tab = next;
		for (const viewer of this.#viewers) viewer.state();
	}

	/** The command session, on this tab; made again when the last one ended (Ardia quit, ssh dropped). */
	async #commands(): Promise<CommandSession> {
		clearTimeout(this.#idle);
		this.#idle = setTimeout(() => void this.#rest(), IDLE_MS).unref();
		const kept = await this.#session?.catch(() => undefined);
		if (kept && !kept.ended) return kept;
		if (this.#closed) throw new ArdiaError("This tab is no longer shared.");
		const opening = (async () => {
			const session = await this.machine.session(this.#name);
			try {
				await this.#select(session);
				return session;
			} catch (error) {
				await session.close();
				throw error;
			}
		})();
		this.#session = opening;
		opening.catch(() => {
			if (this.#session === opening) this.#session = undefined;
		});
		return opening;
	}

	/** Points `session` at the tab, waking it first when Ardia let it sleep or hasn't loaded it since it started. */
	async #select(session: CommandSession): Promise<void> {
		const until = Date.now() + WAKE_MS;
		for (let woken = false; ; ) {
			try {
				await session.run(["tab", this.id]);
				return;
			} catch (error) {
				const { code } = error as ArdiaError;
				if (Date.now() > until || (code !== "tab_asleep" && !(woken && code === "timeout"))) throw error;
				if (!woken) await this.machine.call("apply", { ops: [{ op: "tab.wake", tabs: [this.id] }] });
				woken = true;
				await new Promise((resolve) => setTimeout(resolve, 250));
			}
		}
	}

	/** Lets go of the machine while nobody looks and the agent does nothing; the next use connects again. */
	async #rest(): Promise<void> {
		if (this.#viewers.size > 0 || this.#agents > 0) return;
		const session = await this.#session?.catch(() => undefined);
		this.#session = undefined;
		await session?.close();
	}

	/** Reaches the tab once, so a share of one that is gone fails at once. */
	async connect(): Promise<void> {
		await this.#hold();
		await (await this.#commands()).run(["get", "url"]);
		await this.#look();
	}

	/** Asks Ardia to keep the tab loaded and, on macOS, drawing while it isn't in front. */
	async #hold(): Promise<void> {
		const age = Date.now() - this.#held;
		if (age < HOLD_AGAIN_MS) return;
		// The hold ran out while nobody used the tab: it may have gone to sleep, so it is looked up again.
		if (age > HOLD_SECONDS * 1000 && this.#session) {
			const old = await this.#session.catch(() => undefined);
			this.#session = undefined;
			await old?.close();
		}
		this.#held = Date.now();
		await this.#holds.hold(this.machine, this.id).catch((error: unknown) => {
			this.#held = 0;
			throw error;
		});
	}

	/** Reads the tab's title and address. */
	async #look(): Promise<void> {
		const session = await this.#commands();
		const [title, url] = (await Promise.all([session.run(["get", "title"]), session.run(["get", "url"])])) as [
			{ title?: string },
			{ url?: string },
		];
		this.#set({ title: title.title ?? "", url: url.url ?? "" });
	}

	watch(viewer: Viewer): () => void {
		this.#viewers.add(viewer);
		if (this.#last) viewer.frame(this.#last.jpeg, this.#last.width, this.#last.height);
		if (this.#viewers.size === 1) void this.#tick();
		return () => {
			this.#viewers.delete(viewer);
			if (this.#viewers.size > 0) return;
			clearTimeout(this.#timer);
			// Nobody looks: Ardia stops encoding frames.
			void this.#stopView();
		};
	}

	/** While a pane looks: the view kept running, the title and address current. */
	async #tick(): Promise<void> {
		clearTimeout(this.#timer);
		try {
			await this.#hold();
			await this.#look();
			this.#starting ??= this.#startView().finally(() => {
				this.#starting = undefined;
			});
			await this.#starting;
			await this.#checkDrawn();
			this.#set({ view: "live", problem: undefined });
		} catch (error) {
			await this.#failed(error);
		}
		// A tab closed in Ardia doesn't come back: nothing is left to look at.
		if (this.#viewers.size > 0 && !this.#closed && this.#tab.view !== "closed") {
			clearTimeout(this.#timer);
			this.#timer = setTimeout(() => void this.#tick(), TICK_MS);
		}
	}

	/** A tab behind another one draws nothing where Ardia can't keep it drawing (Linux): the picture would be stale. */
	async #checkDrawn(): Promise<void> {
		const session = await this.#commands();
		const seen = (await session.run(["eval", "--isolated", "document.visibilityState"])) as { result?: unknown };
		if (seen.result === "hidden") throw new ArdiaError("The tab is behind another one.", "tab_hidden");
	}

	async #failed(error: unknown): Promise<void> {
		if (error instanceof ArdiaError && error.code === "tab_hidden") {
			this.#set({ view: "hidden", problem: undefined });
			return;
		}
		// The next look starts over: Ardia may have quit, slept or given the tab another page.
		this.#held = 0;
		this.#view?.end();
		await (await this.#session?.catch(() => undefined))?.close();
		this.#session = undefined;
		const gone = await this.machine.call("tabs.get", { tab: this.id }).then(
			() => false,
			(reason: unknown) => reason instanceof Error && reason.message.startsWith("There's no tab"),
		);
		const problem = error instanceof Error ? error.message : String(error);
		this.#set(gone ? { view: "closed", problem: undefined } : { view: "lost", problem });
	}

	async #startView(): Promise<void> {
		if (this.#view || this.#viewers.size === 0) return;
		const session = await this.#commands();
		// One a server that ended badly left on: its token is gone with it.
		await session.run(["stream", "disable"]);
		const port = await freePort();
		// The token goes through a private folder on the machine: Ardia never prints it.
		const folder = (await this.machine.shell("mktemp -d")).trim();
		let url: string;
		try {
			await session.run(["stream", "enable", "--input", "--port", String(port), "--url-file", `${folder}/url`]);
			url = (await this.machine.shell('cat "$1/url"', [folder])).trim();
		} finally {
			await this.machine.shell('rm -rf "$1"', [folder]).catch(() => {});
		}
		const endForward = await this.machine.forward(port);
		const socket = new WebSocket(url);
		const view: View = {
			socket,
			end: () => {
				if (this.#view === view) this.#view = undefined;
				socket.close();
				endForward();
			},
		};
		socket.onmessage = (event) => this.#message(String(event.data));
		await new Promise<void>((resolve, reject) => {
			socket.onopen = () => resolve();
			socket.onerror = () => reject(new ArdiaError("The live view did not connect."));
		}).catch((error: unknown) => {
			view.end();
			throw error;
		});
		socket.onclose = () => view.end();
		this.#view = view;
		if (this.#viewers.size === 0) await this.#stopView();
	}

	async #stopView(): Promise<void> {
		const view = this.#view;
		if (!view) return;
		view.end();
		this.#last = undefined;
		await (await this.#commands()).run(["stream", "disable"]).catch(() => {});
	}

	#message(text: string): void {
		const message = JSON.parse(text) as {
			type: string;
			data?: string;
			metadata?: { deviceWidth?: number; deviceHeight?: number };
		};
		if (message.type !== "frame" || message.data === undefined) return;
		const frame = {
			jpeg: Buffer.from(message.data, "base64"),
			width: Math.round(message.metadata?.deviceWidth ?? 0),
			height: Math.round(message.metadata?.deviceHeight ?? 0),
		};
		this.#last = frame;
		for (const viewer of this.#viewers) viewer.frame(frame.jpeg, frame.width, frame.height);
	}

	/** The person takes the tab: the agent's command in flight ends, the next ones are refused. */
	take(): void {
		if (this.#tab.control === "you") return;
		this.#pause.abort(new ArdiaError(PAUSED, "paused"));
		this.#set({ control: "you" });
	}

	handBack(): void {
		if (this.#tab.control === "shared") return;
		this.#pause = new AbortController();
		this.#set({ control: "shared" });
	}

	/**
	 * The person's mouse or keyboard, in the order it came: what follows a paste waits for it. Using the page takes
	 * control; the mouse merely passing over it doesn't.
	 */
	input(input: Exclude<PaneInput, { type: "ack" }>): void {
		if (input.type === "paste" || input.type === "chord") {
			this.take();
			const argv = input.type === "paste" ? ["keyboard", "inserttext", "--", input.text] : ["press", input.key];
			const typing = (this.#typing ?? Promise.resolve())
				.then(async () => void (await (await this.#commands()).run(argv)))
				.catch((error: unknown) => this.#set({ problem: error instanceof Error ? error.message : String(error) }))
				.finally(() => {
					if (this.#typing === typing) this.#typing = undefined;
				});
			this.#typing = typing;
			return;
		}
		if (this.#typing) {
			void this.#typing.then(() => this.input(input));
			return;
		}
		// Not while dragging: the pointer stays what it was.
		if (input.type === "input_mouse" && (input.button === "none" || input.eventType === "mouseReleased")) {
			this.#pointed = { x: input.x, y: input.y };
			void this.#point();
		}
		if (input.type === "input_mouse" && input.eventType === "mouseMoved") {
			if (this.#tab.control !== "you") return;
		} else this.take();
		if (this.#view?.socket.readyState === WebSocket.OPEN) this.#view.socket.send(JSON.stringify(input));
	}

	/** Asks the page which mouse pointer it wants, one question at a time, each about the latest place. */
	async #point(): Promise<void> {
		if (this.#asking) return;
		this.#asking = true;
		try {
			while (this.#pointed && this.#tab.view === "live" && !this.#closed) {
				const { x, y } = this.#pointed;
				this.#pointed = undefined;
				const session = await this.#commands();
				const { result } = (await session.run(["eval", "--isolated", cursorScript(x, y)])) as { result?: unknown };
				this.#set({ cursor: cursorOf(result) });
			}
		} catch {
			// The pointer stays what it was; the next look says what is wrong with the tab.
		} finally {
			this.#asking = false;
		}
	}

	async navigate(url: string): Promise<void> {
		await this.machine.call("tabs.navigate", { tab: this.id, url });
	}

	async move(where: "back" | "forward" | "reload"): Promise<void> {
		await this.machine.call(`tabs.${where}`, { tab: this.id });
	}

	/** Brings the tab to the front in Ardia. */
	async show(): Promise<void> {
		await this.machine.call("tabs.focus", { tab: this.id });
	}

	/** One tool call of the agent's. */
	async agent(tool: ToolName, args: Readonly<Record<string, unknown>>): Promise<unknown> {
		const { signal } = this.#pause;
		if (tool === "status") {
			await this.#look();
			const { title, url, control } = this.#tab;
			return { title, url, control: control === "you" ? "person" : "shared" };
		}
		signal.throwIfAborted();
		this.#agents++;
		this.#set({ agentBusy: true });
		try {
			await this.#hold();
			const session = await this.#commands();
			signal.throwIfAborted();
			const answer = await this.#act(session, tool, args, signal);
			// Never an answer from a page the person was already using.
			signal.throwIfAborted();
			return answer;
		} catch (error) {
			signal.throwIfAborted();
			if (error instanceof ArdiaError && error.code === "tab_hidden")
				throw new ArdiaError(
					"This tab is behind another one in Ardia and can't take input there. Ask the person to press Show in Ardia in the pane.",
					"tab_hidden",
				);
			throw error;
		} finally {
			this.#agents--;
			this.#set({ agentBusy: this.#agents > 0 });
		}
	}

	async #act(
		session: CommandSession,
		tool: ToolName,
		args: Readonly<Record<string, unknown>>,
		signal: AbortSignal,
	): Promise<unknown> {
		switch (tool) {
			case "navigate":
				await this.navigate(String(args.url));
				return this.#loaded(signal);
			case "back":
			case "forward":
			case "reload":
				await this.move(tool);
				return this.#loaded(signal);
			case "screenshot":
				return { jpeg: await this.#screenshot(session, signal) };
			default:
				return session.run(argvOf(tool, args), signal, 45_000);
		}
	}

	/** Waits until the tab stopped loading (half a minute at most); where it is then. */
	async #loaded(signal: AbortSignal): Promise<unknown> {
		const until = Date.now() + LOAD_MS;
		let loading = true;
		while (loading && Date.now() < until) {
			await new Promise((resolve) => setTimeout(resolve, 150));
			signal.throwIfAborted();
			loading = ((await this.machine.call("tabs.get", { tab: this.id })) as { loading?: boolean }).loading === true;
		}
		await this.#look();
		return { title: this.#tab.title, url: this.#tab.url, ...(loading ? { stillLoading: true } : {}) };
	}

	async #screenshot(session: CommandSession, signal: AbortSignal): Promise<string> {
		const folder = (await this.machine.shell("mktemp -d")).trim();
		try {
			await session.run(["screenshot", `${folder}/page.jpg`, "--screenshot-format", "jpeg"], signal);
			return (await this.machine.shell('base64 < "$1/page.jpg"', [folder])).replaceAll(/\s/g, "");
		} finally {
			await this.machine.shell('rm -rf "$1"', [folder]).catch(() => {});
		}
	}

	/** Stops sharing; the tab stays open in Ardia. */
	async close(): Promise<void> {
		this.#closed = true;
		clearTimeout(this.#timer);
		clearTimeout(this.#idle);
		this.#pause.abort(new ArdiaError("This tab is no longer shared.", "unshared"));
		await this.#starting?.catch(() => {});
		this.#view?.end();
		const session = await this.#session?.catch(() => undefined);
		await Promise.all([session?.close(), this.#holds.release(this.machine, this.id).catch(() => {})]);
	}
}

/** A tool as `ardia browse` arguments. The contract keeps a target from being a flag; free text goes after `--`. */
export function argvOf(tool: ToolName, args: Readonly<Record<string, unknown>>): string[] {
	const text = (name: string) => String(args[name]);
	switch (tool) {
		case "snapshot":
			return args.all === true ? ["snapshot"] : ["snapshot", "-i"];
		case "fill":
			return ["fill", text("target"), "--", text("text")];
		case "click":
		case "hover":
			return [tool, text("target")];
		case "select":
			return ["select", text("target"), text("value")];
		case "press":
			return ["press", text("key")];
		case "scroll":
			return ["scroll", text("direction"), String(args.pixels ?? 600)];
		case "wait":
			return args.text === undefined
				? ["wait", String(args.milliseconds ?? 1000)]
				: ["wait", "--text", text("text"), "--timeout", String(args.milliseconds ?? 10_000)];
		case "read":
			return ["read"];
		default:
			throw new ArdiaError(`${tool} is not a command.`);
	}
}
