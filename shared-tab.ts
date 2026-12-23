// One Ardia tab shared with one session: its live view, the person's input and the agent's commands. The tab is the
// person's own and stays open in Ardia whatever happens here. Both use it at once, as they would if the person used it
// in Ardia. While it is paused the agent's commands are refused, and one still running is cancelled, its answer dropped.

import type { PaneInput, PaneState, Picked, ToolName } from "./contract.ts";
import { HOLD_SECONDS, type Holds } from "./holds.ts";
import { describedOf, describeScript, pointerOf, pointerScript } from "./in-page.ts";
import { ArdiaError } from "./link.ts";
import { type CommandSession, freePort, type Machine } from "./machine.ts";
import { Paced } from "./paced.ts";
import { TabSession } from "./tab-session.ts";

/** A pane looking at the tab. */
export type Viewer = {
	state(): void;
	/** One picture (JPEG or WebP) and the size of the page it shows, in CSS pixels. */
	frame(picture: Uint8Array, width: number, height: number): void;
};

type Tab = NonNullable<PaneState["tab"]>;
type View = { readonly socket: WebSocket; readonly end: () => void };
type Frame = { readonly picture: Uint8Array; readonly width: number; readonly height: number };

/** How long Ardia keeps a tab drawing in the background after we last asked (its limit), and when we ask again. */
const HOLD_AGAIN_MS = 120_000;
const TICK_MS = 1500;
/** How long an unused command session stays open. The agent's keeps the refs of its last snapshot a while longer. */
const IDLE_MS = 60_000;
const AGENT_IDLE_MS = 120_000;
const LOAD_MS = 30_000;
/** How long the page must rest before its sharp picture is taken: less than a text cursor takes to blink. */
const STILL_MS = 300;
/** The sharp pictures kept: enough for the two of a blinking cursor. */
const SHARP = 4;
/** How long a key or a click takes to arrive at most: it goes another way than a paste, and nothing tells when. */
const ARRIVES_MS = 100;
const PAUSED = "The person has paused you in this tab. Wait until they let you go on; do not retry in a loop.";

export class SharedTab {
	readonly machine: Machine;
	readonly id: string;
	readonly #holds: Holds;
	readonly #viewers = new Set<Viewer>();
	/**
	 * The live view's and the person's, only while a pane looks: Ardia admits few. A session runs one command after
	 * another, input included, so the agent has its own.
	 */
	readonly #own: TabSession;
	readonly #agent: TabSession;
	readonly #paced = new Paced((input) => {
		if (input.type !== "input_mouse" || !["mouseMoved", "mouseWheel"].includes(input.eventType))
			this.#hit = Date.now();
		if (this.#view?.socket.readyState === WebSocket.OPEN) this.#view.socket.send(JSON.stringify(input));
	});
	#view: View | undefined;
	#starting: Promise<void> | undefined;
	#timer: NodeJS.Timeout | undefined;
	#still: NodeJS.Timeout | undefined;
	#sharpening = false;
	/** The latest sharp pictures by the frame they stand for: a cursor that blinks brings the same two frames forever. */
	readonly #sharp = new Map<string, Uint8Array>();
	/** The person's input still on its way behind a paste or a chord. */
	#queue: Promise<void> = Promise.resolve();
	#queued = 0;
	/** When the last key or click went. */
	#hit = 0;
	/** Where the person last pointed, while the page is still to be asked about it. */
	#pointed: { x: number; y: number } | undefined;
	#asking = false;
	#held = 0;
	#agents = 0;
	#pause = new AbortController();
	/** The picture shown now, and Ardia's latest frame as it came. */
	#last: Frame | undefined;
	#lastData: string | undefined;
	#closed = false;
	#tab: Tab;

	constructor(machine: Machine, id: string, name: string, holds: Holds) {
		this.machine = machine;
		this.id = id;
		this.#holds = holds;
		this.#own = new TabSession(machine, id, name, IDLE_MS, () => this.#viewers.size > 0);
		this.#agent = new TabSession(machine, id, `${name}-pi`, AGENT_IDLE_MS, () => this.#agents > 0);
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

	/** Reaches the tab once, so a share of one that is gone fails at once. */
	async connect(): Promise<void> {
		await this.#hold();
		await this.#look(await this.#agent.get());
	}

	/** Asks Ardia to keep the tab loaded and, on macOS, drawing while it isn't in front. */
	async #hold(): Promise<void> {
		const age = Date.now() - this.#held;
		if (age < HOLD_AGAIN_MS) return;
		// The hold ran out while nobody used the tab: it may have gone to sleep, so it is looked up again.
		if (age > HOLD_SECONDS * 1000) await Promise.all([this.#own.end(), this.#agent.end()]);
		this.#held = Date.now();
		await this.#holds.hold(this.machine, this.id).catch((error: unknown) => {
			this.#held = 0;
			throw error;
		});
	}

	/** Reads the tab's title and address. */
	async #look(session: CommandSession): Promise<void> {
		const [title, url] = (await Promise.all([session.run(["get", "title"]), session.run(["get", "url"])])) as [
			{ title?: string },
			{ url?: string },
		];
		this.#set({ title: title.title ?? "", url: url.url ?? "" });
	}

	watch(viewer: Viewer): () => void {
		this.#viewers.add(viewer);
		if (this.#last) viewer.frame(this.#last.picture, this.#last.width, this.#last.height);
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
			await this.#look(await this.#own.get());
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
		const session = await this.#own.get();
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
		// The agent's command may still end well; a session it doesn't use starts over too.
		await Promise.all([this.#own.end(), this.#agents === 0 && this.#agent.end()]);
		const gone = await this.machine.call("tabs.get", { tab: this.id }).then(
			() => false,
			(reason: unknown) => reason instanceof Error && reason.message.startsWith("There's no tab"),
		);
		const problem = error instanceof Error ? error.message : String(error);
		this.#set(gone ? { view: "closed", problem: undefined } : { view: "lost", problem });
	}

	async #startView(): Promise<void> {
		if (this.#view || this.#viewers.size === 0) return;
		const session = await this.#own.get();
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
		clearTimeout(this.#still);
		this.#paced.clear();
		this.#last = undefined;
		this.#lastData = undefined;
		this.#sharp.clear();
		await (await this.#own.get()).run(["stream", "disable"]).catch(() => {});
	}

	#message(text: string): void {
		const message = JSON.parse(text) as {
			type: string;
			data?: string;
			metadata?: { deviceWidth?: number; deviceHeight?: number };
		};
		// Ardia repeats a frame when a picture is taken: the sharp one stays.
		if (message.type !== "frame" || message.data === undefined || message.data === this.#lastData) return;
		this.#lastData = message.data;
		const sharp = this.#sharp.get(message.data);
		const frame = {
			picture: sharp ?? Buffer.from(message.data, "base64"),
			width: Math.round(message.metadata?.deviceWidth ?? 0),
			height: Math.round(message.metadata?.deviceHeight ?? 0),
		};
		this.#show(frame);
		clearTimeout(this.#still);
		if (!sharp) this.#sharpenSoon(frame, message.data);
	}

	#sharpenSoon(frame: Frame, data: string): void {
		this.#still = setTimeout(() => void this.#sharpen(frame, data), STILL_MS);
	}

	#show(frame: Frame): void {
		this.#last = frame;
		for (const viewer of this.#viewers) viewer.frame(frame.picture, frame.width, frame.height);
	}

	/** Shows the page at rest as sharp as its own screen does, unless it moved again meanwhile. */
	async #sharpen(frame: Frame, data: string): Promise<void> {
		if (this.#last !== frame) return;
		if (this.#sharpening) return this.#sharpenSoon(frame, data);
		this.#sharpening = true;
		try {
			const picture = Buffer.from(await this.#screenshot(await this.#own.get(), "webp"), "base64");
			if (this.#last !== frame) return;
			this.#sharp.set(data, picture);
			if (this.#sharp.size > SHARP) this.#sharp.delete(this.#sharp.keys().next().value!);
			this.#show({ ...frame, picture });
		} catch {
			// The frame is good enough; the next look says what is wrong with the tab.
		} finally {
			this.#sharpening = false;
		}
	}

	/** Stops the agent here: its command in flight ends, the next ones are refused. */
	pause(): void {
		if (this.#tab.control === "paused") return;
		this.#pause.abort(new ArdiaError(PAUSED, "paused"));
		this.#set({ control: "paused" });
	}

	resume(): void {
		if (this.#tab.control === "shared") return;
		this.#pause = new AbortController();
		this.#set({ control: "shared" });
	}

	/** The person's mouse or keyboard, in the order it came: what follows a paste or a chord waits for it. */
	input(input: Exclude<PaneInput, { type: "ack" }>): void {
		if (input.type === "paste" || input.type === "chord") {
			const argv = input.type === "paste" ? ["keyboard", "inserttext", "--", input.text] : ["press", input.key];
			this.#later(async () => {
				this.#paced.flush();
				await new Promise((resolve) => setTimeout(resolve, this.#hit + ARRIVES_MS - Date.now()));
				await (await this.#own.get()).run(argv);
			});
		} else if (this.#queued > 0) this.#later(async () => this.#direct(input));
		else this.#direct(input);
	}

	#later(work: () => Promise<void>): void {
		this.#queued++;
		this.#queue = this.#queue
			.then(work)
			.catch((error: unknown) => this.#set({ problem: error instanceof Error ? error.message : String(error) }))
			.finally(() => {
				this.#queued--;
			});
	}

	#direct(input: Extract<PaneInput, { type: "input_mouse" | "input_keyboard" }>): void {
		if (input.type === "input_mouse") {
			// Not while dragging: the pointer stays what it was.
			if (input.button === "none" || input.eventType === "mouseReleased") {
				this.#pointed = { x: input.x, y: input.y };
				void this.#point();
			}
			// A mouse merely passing over the picture would close a menu the agent holds open.
			if (input.eventType === "mouseMoved" && input.button === "none" && this.#agents > 0) return;
		}
		this.#paced.push(input);
	}

	/** Asks the page which mouse pointer it wants, one question at a time, each about the latest place. */
	async #point(): Promise<void> {
		if (this.#asking) return;
		this.#asking = true;
		try {
			while (this.#pointed && this.#tab.view === "live" && !this.#closed) {
				const { x, y } = this.#pointed;
				this.#pointed = undefined;
				const session = await this.#own.get();
				const { result } = (await session.run(["eval", "--isolated", pointerScript(x, y)])) as { result?: unknown };
				this.#set({ cursor: pointerOf(result) });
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

	/** The element at a point of the page, and a picture of the page with it, for a person's comment. */
	async pick(x: number, y: number): Promise<Picked> {
		const session = await this.#own.get();
		const { result } = (await session.run(["eval", "--isolated", describeScript(x, y)])) as { result?: unknown };
		const described = describedOf(result);
		if (!described) throw new ArdiaError("There is nothing to comment on at that point.");
		const jpeg = await this.#screenshot(session, "jpeg");
		await this.#look(session);
		return { ...described, jpeg, title: this.#tab.title, url: this.#tab.url };
	}

	/** One tool call of the agent's. */
	async agent(tool: ToolName, args: Readonly<Record<string, unknown>>): Promise<unknown> {
		const { signal } = this.#pause;
		if (tool === "status") {
			await this.#look(await this.#agent.get());
			const { title, url, control } = this.#tab;
			return { title, url, control };
		}
		signal.throwIfAborted();
		this.#agents++;
		this.#set({ agentBusy: true });
		try {
			await this.#hold();
			const session = await this.#agent.get();
			signal.throwIfAborted();
			const answer = await this.#act(session, tool, args, signal);
			// Nothing seen after the pause gets out: the person may be typing a password.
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
				return this.#loaded(session, signal);
			case "back":
			case "forward":
			case "reload":
				await this.move(tool);
				return this.#loaded(session, signal);
			case "screenshot":
				return { jpeg: await this.#screenshot(session, "jpeg", signal) };
			default:
				return session.run(argvOf(tool, args), signal, 45_000);
		}
	}

	/** Waits until the tab stopped loading (half a minute at most); where it is then. */
	async #loaded(session: CommandSession, signal: AbortSignal): Promise<unknown> {
		const until = Date.now() + LOAD_MS;
		let loading = true;
		while (loading && Date.now() < until) {
			await new Promise((resolve) => setTimeout(resolve, 150));
			signal.throwIfAborted();
			loading = ((await this.machine.call("tabs.get", { tab: this.id })) as { loading?: boolean }).loading === true;
		}
		await this.#look(session);
		return { title: this.#tab.title, url: this.#tab.url, ...(loading ? { stillLoading: true } : {}) };
	}

	/** What the tab shows, in base64. */
	async #screenshot(session: CommandSession, format: "jpeg" | "webp", signal?: AbortSignal): Promise<string> {
		const folder = (await this.machine.shell("mktemp -d")).trim();
		const quality = format === "webp" ? ["--screenshot-quality", "90"] : [];
		try {
			await session.run(["screenshot", `${folder}/page`, "--screenshot-format", format, ...quality], signal);
			return (await this.machine.shell('base64 < "$1/page"', [folder])).replaceAll(/\s/g, "");
		} finally {
			await this.machine.shell('rm -rf "$1"', [folder]).catch(() => {});
		}
	}

	/** Stops sharing; the tab stays open in Ardia. */
	async close(): Promise<void> {
		this.#closed = true;
		clearTimeout(this.#timer);
		clearTimeout(this.#still);
		this.#paced.clear();
		this.#pause.abort(new ArdiaError("This tab is no longer shared.", "unshared"));
		await this.#starting?.catch(() => {});
		this.#view?.end();
		await Promise.all([
			this.#own.close(),
			this.#agent.close(),
			this.#holds.release(this.machine, this.id).catch(() => {}),
		]);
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
