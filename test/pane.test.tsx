import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { fireEvent, waitFor } from "@testing-library/dom";
import type { PaneInput, PaneState, Picked } from "../contract.ts";
import { ArdiaPane, addressOf, type Calls, type Comment, type MachineChoice } from "../pane.tsx";
import { PhoneField } from "../phone-keyboard.tsx";
import { Screen } from "../screen.tsx";
import { scaleOf } from "../zoom.tsx";

let page: PageStandIns;
const NodeSocket = globalThis.WebSocket;
/** The pane's socket: the test says what the server pushes. */
class Socket {
	static readonly OPEN = 1;
	static last: Socket | undefined;
	readyState = 1;
	onmessage?: (event: { data: string }) => void;
	onclose?: () => void;
	constructor() {
		Socket.last = this;
	}
	send() {}
	close() {}
}
beforeEach(async () => {
	page = await pageStandIns({}, context);
});
afterEach(async () => {
	globalThis.WebSocket = NodeSocket;
	await page.close(context);
	assert.deepEqual(page.errors, []);
});

const MACHINES: readonly MachineChoice[] = [
	{ at: "box", name: "Linux box", offline: false },
	{ at: "old", name: "Old Mac", offline: true },
	{ at: "mac", name: "My Mac", offline: false },
];

const PICKED: Picked = {
	title: "A",
	url: "https://a.test/",
	element: '{"tag":"button"}',
	region: { x: 10, y: 20, width: 30, height: 40 },
	jpeg: "",
};

function open(made: Partial<Calls> = {}, machines = MACHINES.slice(2), comment: Comment = async () => {}) {
	Socket.last = undefined;
	globalThis.WebSocket = Socket as unknown as typeof WebSocket;
	const called: unknown[][] = [];
	const note =
		(name: string) =>
		async (...args: unknown[]) =>
			void called.push([name, ...args]);
	const calls: Calls = {
		attach: async () => "/x/live",
		tabs: async () => [
			{
				id: "p1",
				name: "Home",
				color: "purple",
				isDefault: true,
				tabs: [{ id: "t2", title: "News", url: "https://news.example.com/" }],
			},
			{
				id: "p2",
				name: "Work",
				color: "#00ff00",
				isDefault: false,
				tabs: [{ id: "t1", title: "Pull requests", url: "https://github.com/pulls" }],
			},
		],
		icons: async () => [{ icon: "data:image/png;base64,AA==", tabs: ["t1"] }],
		bind: note("bind"),
		press: note("press"),
		navigate: note("navigate"),
		pick: async () => PICKED,
		...made,
	};
	page.render(<ArdiaPane calls={calls} comment={comment} machines={machines} />);
	return { called };
}
async function push(state: PaneState) {
	for (let tries = 0; Socket.last?.onmessage === undefined && tries < 100; tries++)
		await new Promise((resolve) => setTimeout(resolve, 5));
	Socket.last!.onmessage!({ data: JSON.stringify(state) });
}

it("lists the open tabs by profile with their icons, narrows them, and shares the one picked or a new one", async () => {
	const { called } = open();
	await push({ hosts: [] });
	const box = await page.screen.findByRole("textbox", { name: "Find a tab or enter an address" });
	const work = await page.screen.findByRole("region", { name: "Work" });
	assert.ok(page.screen.getByRole("region", { name: "Home" }).textContent.includes("News"));
	await waitFor(() => assert.equal(work.querySelector("img")?.getAttribute("src"), "data:image/png;base64,AA=="));
	await page.user.type(box, "pull");
	assert.equal(page.screen.queryByRole("region", { name: "Home" }), null);
	await page.user.click(page.screen.getByText("Pull requests"));
	await page.user.clear(box);
	await page.user.type(box, "example.com{Enter}");
	await page.user.selectOptions(page.screen.getByRole("combobox", { name: "Profile for a new tab" }), "Work");
	await page.user.type(box, "/b{Enter}");
	assert.deepEqual(called, [
		["bind", "mac", { tab: "t1" }],
		["bind", "mac", { url: "https://example.com", profile: "p1" }],
		["bind", "mac", { url: "https://example.com/b", profile: "p2" }],
	]);
});

it("opens on the first machine whose Ardia answers, and says why when a picked one doesn't", async () => {
	const asked: string[] = [];
	const tabs = async (at: string) => {
		asked.push(at);
		if (at === "mac") return [];
		throw new Error(`no Ardia on ${at}`);
	};
	open({ tabs }, MACHINES as MachineChoice[]);
	await push({ hosts: ["ssh:elsewhere"] });
	await page.screen.findByText("No web pages are open there.");
	// React mounts twice in a test.
	assert.deepEqual([...new Set(asked)], ["box", "mac"]);
	const machine = page.screen.getByRole<HTMLSelectElement>("combobox", { name: "Machine" });
	assert.equal(machine.value, "mac");
	assert.deepEqual(
		[...machine.options].map(({ text, disabled }) => [text, disabled]),
		[
			["Linux box", false],
			["Old Mac (offline)", true],
			["My Mac", false],
			["elsewhere (SSH)", false],
			["Another host over SSH…", false],
		],
	);
	await page.user.selectOptions(machine, "box");
	await page.screen.findByText("no Ardia on box");
	assert.equal(asked.at(-1), "box");
	await page.user.selectOptions(machine, "Another host over SSH…");
	await page.user.type(page.screen.getByRole("textbox", { name: "SSH host" }), "my-mac{Enter}");
	await page.screen.findByText("no Ardia on ssh:my-mac");
});

it("asks again by itself when no machine answered, and says of each why", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const pass = async (ms: number) => {
		t.mock.timers.tick(ms);
		for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
	};
	let awake = false;
	const tabs = async (at: string) => {
		if (at === "box") throw new Error("not installed");
		if (!awake) throw new Error("offline");
		return [];
	};
	// The last used first; the machine that wakes isn't the one the list ended on.
	open({ tabs }, [MACHINES[2]!, MACHINES[0]!]);
	for (let i = 0; i < 20 && !Socket.last?.onmessage; i++) await pass(5);
	Socket.last!.onmessage!({ data: JSON.stringify({ hosts: [] }) });
	await pass(1);
	await pass(1);
	const text = () => document.body.textContent;
	assert.match(text(), /No Ardia answered.*My Mac: offline.*Linux box: not installed/);
	await pass(4000);
	assert.match(text(), /No Ardia answered/);
	awake = true;
	await pass(4000);
	await pass(1);
	assert.match(text(), /No web pages are open there/);
	assert.equal(page.screen.getByRole<HTMLSelectElement>("combobox", { name: "Machine" }).value, "mac");
});

it("folds a profile, and shows its matches while searching", async () => {
	open();
	await push({ hosts: [] });
	const work = await page.screen.findByRole("button", { name: /^Work/ });
	await page.user.click(work);
	assert.equal(page.screen.queryByText("Pull requests"), null);
	assert.ok(page.screen.getByText("News"));
	const box = page.screen.getByRole("textbox", { name: "Find a tab or enter an address" });
	await page.user.type(box, "pull");
	assert.ok(page.screen.getByText("Pull requests"));
	await page.user.clear(box);
	assert.equal(page.screen.queryByText("Pull requests"), null);
	await page.user.click(page.screen.getByRole("button", { name: /^Work/ }));
	assert.ok(page.screen.getByText("Pull requests"));
});

it("switches the shared tab from a list over it, or goes back to it", async () => {
	const { called } = open();
	const tab = {
		id: "t2",
		at: "mac",
		title: "News",
		url: "https://news.example.com/",
		control: "shared",
		agentBusy: false,
		view: "live",
	} as const;
	await push({ hosts: [], tab });
	await page.user.click(await page.screen.findByRole("button", { name: "News" }));
	await page.screen.findByText("Pull requests");
	await page.user.keyboard("{Escape}");
	assert.equal(page.screen.queryByText("Pull requests"), null);
	await page.user.click(page.screen.getByRole("button", { name: "New tab" }));
	// The address box has the focus.
	await page.screen.findByText("Pull requests");
	await page.user.keyboard("example.com{Enter}");
	await page.screen.findByRole("button", { name: "Pause Pi" });
	assert.equal(page.screen.queryByText("Pull requests"), null);
	await page.user.click(page.screen.getByRole("button", { name: "News" }));
	await page.user.click(await page.screen.findByText("Pull requests"));
	assert.deepEqual(called, [
		["bind", "mac", { url: "https://example.com", profile: "p1" }],
		["bind", "mac", { tab: "t1" }],
	]);
});

it("shows what Pi does, pauses it and lets it go on, and says why nothing shows", async () => {
	const { called } = open();
	const tab = {
		id: "t1",
		at: "mac",
		title: "A",
		url: "https://a.test/",
		control: "shared",
		agentBusy: true,
		view: "live",
	} as const;
	await push({ hosts: [], tab });
	await page.screen.findByText("Pi is using this tab");
	await page.user.click(page.screen.getByRole("button", { name: "Pause Pi" }));
	await push({ hosts: [], tab: { ...tab, agentBusy: false, control: "paused" } });
	await page.user.click(await page.screen.findByRole("button", { name: "Resume Pi" }));
	await push({ hosts: [], tab: { ...tab, view: "closed" } });
	await page.screen.findByText("This tab was closed in Ardia.");
	await page.user.click(page.screen.getByRole("button", { name: "Unbind" }));
	assert.deepEqual(called, [
		["press", "pause"],
		["press", "resume"],
		["press", "unbind"],
	]);
});

it("maps the mouse to the web page's pixels, and keys, chords and paste to its focus", async () => {
	const sent: PaneInput[] = [];
	const zoomed: number[] = [];
	const canvas = { current: null as HTMLCanvasElement | null };
	page.render(
		<Screen
			canvas={canvas}
			size={{ width: 1000, height: 800 }}
			scale={0.5}
			onZoom={(scale) => zoomed.push(scale)}
			onRoom={() => {}}
			send={(input) => sent.push(input)}
		/>,
	);
	const surface = await page.screen.findByRole("application");
	const picture = canvas.current!;
	// React's effects of the first commit: the wheel's listener.
	await new Promise((resolve) => setImmediate(resolve));
	canvas.current!.getBoundingClientRect = () => new DOMRect(10, 20, 500, 400);
	// No layout here to stop the picture at its edges: it is at its right one, with 30 pixels left below.
	let top = 0;
	Object.defineProperties(surface, {
		scrollLeft: { get: () => 0, set: () => {} },
		scrollTop: {
			get: () => top,
			set: (to: number) => {
				top = Math.min(30, to);
			},
		},
	});
	fireEvent.wheel(surface, { deltaY: 100 });
	assert.deepEqual([top, sent], [30, []]);
	// Beside the picture, as on a scrollbar: not the page's.
	fireEvent.mouseDown(surface, { clientX: 5, clientY: 5 });
	fireEvent.mouseUp(surface, { clientX: 5, clientY: 5 });
	fireEvent.mouseDown(picture, { clientX: 60, clientY: 120, detail: 2 });
	fireEvent.mouseUp(surface, { clientX: 9999, clientY: 0 });
	fireEvent.wheel(surface, { clientX: 10, clientY: 20, deltaY: 3, deltaMode: 1 });
	fireEvent.wheel(surface, { clientX: 10, clientY: 20, deltaY: -10, ctrlKey: true });
	assert.deepEqual(
		zoomed.map((scale) => scale.toFixed(2)),
		["0.55"],
	);
	fireEvent.keyDown(surface, { key: "Shift", shiftKey: true });
	fireEvent.keyDown(surface, { key: "A", code: "KeyA", keyCode: 65, shiftKey: true });
	fireEvent.keyDown(surface, { key: "v", metaKey: true });
	fireEvent.keyDown(surface, { key: "a", metaKey: true });
	fireEvent.paste(surface, { clipboardData: { getData: () => "pasted" } });
	assert.deepEqual(sent, [
		{ type: "input_mouse", eventType: "mousePressed", x: 100, y: 200, button: "left", clickCount: 2, modifiers: 0 },
		{ type: "input_mouse", eventType: "mouseReleased", x: 999, y: 0, button: "left", clickCount: 1, modifiers: 0 },
		{
			type: "input_mouse",
			eventType: "mouseWheel",
			x: 0,
			y: 0,
			button: "none",
			deltaX: 0,
			deltaY: 48,
			modifiers: 0,
		},
		{
			type: "input_keyboard",
			eventType: "keyDown",
			key: "A",
			code: "KeyA",
			text: "A",
			windowsVirtualKeyCode: 65,
			modifiers: 8,
		},
		{ type: "chord", key: "Meta+a" },
		{ type: "paste", text: "pasted" },
	]);
});

/** A screen of a page twice as large as its picture, which has its top left at (0, 0) and can scroll to `most` down. */
async function screen(most = 0, more: Partial<Parameters<typeof Screen>[0]> = {}) {
	const sent: PaneInput[] = [];
	const zoomed: number[] = [];
	const canvas = { current: null as HTMLCanvasElement | null };
	page.render(
		<Screen
			canvas={canvas}
			size={{ width: 1000, height: 800 }}
			scale={0.5}
			onZoom={(scale) => zoomed.push(scale)}
			onRoom={() => {}}
			send={(input) => sent.push(input)}
			{...more}
		/>,
	);
	const surface = await page.screen.findByRole("application");
	// React's effects of the first commit.
	await new Promise((resolve) => setImmediate(resolve));
	canvas.current!.getBoundingClientRect = () => new DOMRect(0, 0, 500, 400);
	let top = 0;
	Object.defineProperties(surface, {
		scrollLeft: { get: () => 0, set: () => {} },
		scrollTop: {
			get: () => top,
			set: (to: number) => {
				top = Math.max(0, Math.min(most, to));
			},
		},
	});
	const finger = (type: "Down" | "Move" | "Up", clientX: number, clientY: number, pointerId = 1) =>
		fireEvent[`pointer${type}`](canvas.current!, { pointerId, pointerType: "touch", clientX, clientY });
	const mice = () => sent.map((input) => (input.type === "input_mouse" ? [input.eventType, input.x, input.y] : input));
	return { sent, mice, zoomed, finger, canvas, top: () => top };
}

it("clicks where a finger taps, and scrolls the picture, then the page, with one that moves", async () => {
	const { sent, mice, finger, top } = await screen(30);
	finger("Down", 100, 200);
	finger("Up", 100, 200);
	assert.deepEqual(mice(), [
		["mousePressed", 200, 400],
		["mouseReleased", 200, 400],
	]);
	sent.length = 0;
	finger("Down", 100, 200);
	finger("Move", 100, 180);
	finger("Move", 100, 150);
	assert.deepEqual([top(), sent], [30, []]);
	finger("Move", 100, 140);
	finger("Up", 100, 140);
	assert.equal(sent.length > 0, true);
	const [wheel] = sent;
	assert.ok(wheel?.type === "input_mouse" && wheel.eventType === "mouseWheel");
	// Ten pixels of the finger are twenty of the page, turned at where the finger went down.
	assert.deepEqual([wheel.x, wheel.y, Math.abs(wheel.deltaX ?? 0), wheel.deltaY], [200, 400, 0, 20]);
	// Once the page has come to rest, the mouse is off it.
	await waitFor(() => assert.deepEqual(mice().at(-1), ["mouseMoved", -1, -1]));
});

it("holds the mouse button under a resting finger, and zooms with two", async () => {
	const { mice, zoomed, finger } = await screen();
	finger("Down", 100, 100);
	await new Promise((resolve) => setTimeout(resolve, 500));
	finger("Move", 150, 100);
	finger("Up", 150, 100);
	const held = [
		["mousePressed", 200, 200],
		["mouseMoved", 300, 200],
		["mouseReleased", 300, 200],
	];
	assert.deepEqual(mice(), held);
	finger("Down", 100, 100, 1);
	finger("Down", 200, 100, 2);
	finger("Move", 250, 100, 2);
	finger("Up", 250, 100, 2);
	finger("Up", 100, 100, 1);
	assert.deepEqual(zoomed, [0.75]);
	assert.deepEqual(mice(), held);
});

it("types what a phone's keyboard makes: letters, corrections, whole words and lines", async () => {
	const sent: PaneInput[] = [];
	const field = { current: null as HTMLTextAreaElement | null };
	page.render(<PhoneField field={field} send={(input) => sent.push(input)} />);
	await waitFor(() => assert.ok(field.current));
	field.current!.focus();
	const now = (value: string) => fireEvent.input(field.current!, { target: { value } });
	const said = () =>
		sent
			.splice(0)
			.filter((input) => input.type !== "input_keyboard" || input.eventType === "keyDown")
			.map((input) =>
				input.type === "paste" ? input.text : "key" in input ? [input.key, "text" in input && input.text] : input,
			);
	now(" t");
	assert.deepEqual(said(), [["t", "t"]]);
	now(" teh");
	assert.deepEqual(said(), ["eh"]);
	now(" the ");
	assert.deepEqual(said(), [["Backspace", false], ["Backspace", false], "he "]);
	now(" the \n");
	assert.deepEqual(said(), [["Enter", "\r"]]);
	assert.equal(field.current!.value, " ");
	now("");
	assert.deepEqual([said(), field.current!.value], [[["Backspace", false]], " "]);
	now(" 👍");
	assert.deepEqual(said(), ["👍"]);
	now(" 👎");
	assert.deepEqual(said(), [["Backspace", false], "👎"]);
	fireEvent.keyDown(field.current!, { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 });
	assert.deepEqual(said(), [["ArrowLeft", false]]);
});

it("sends a comment on the element picked, keeps one that didn't go, and clicks nothing meanwhile", async () => {
	const sent: unknown[][] = [];
	let fail = true;
	open({}, MACHINES.slice(2), async (...args) => {
		if (fail) throw new Error("no upload");
		sent.push(args.slice(0, 2));
	});
	const tab = { id: "t1", at: "mac", title: "A", url: "https://a.test/", agentBusy: false, view: "live" } as const;
	await push({ hosts: [], tab: { ...tab, control: "shared" } });
	await page.user.click(await page.screen.findByRole("button", { name: "Annotate" }));
	page.screen.getByText("Pick the element to comment on.");
	const picture = page.screen.getByRole("application").querySelector("canvas")!;
	fireEvent.mouseDown(picture, { clientX: 5, clientY: 5 });
	const box = await page.screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Comment" });
	assert.equal(document.activeElement, box);
	await page.user.type(box, "make it blue{Enter}");
	await page.screen.findByText("no upload");
	assert.equal(box.value, "make it blue");
	fail = false;
	await page.user.click(page.screen.getByRole("button", { name: "Send to Pi" }));
	await waitFor(() => assert.equal(page.screen.queryByRole("textbox", { name: "Comment" }), null));
	assert.deepEqual(sent, [[PICKED, "make it blue"]]);
});

it("shows all of the page or fills the pane with it, and enlarges it only when asked", () => {
	const wide = { width: 1500, height: 900 };
	assert.equal(scaleOf("fit", wide, { width: 500, height: 720 }), 1 / 3);
	assert.equal(scaleOf("fill", wide, { width: 500, height: 720 }), 0.8);
	assert.equal(scaleOf("fill", wide, { width: 500, height: 2000 }), 1);
	assert.equal(scaleOf("fit", wide, { width: 3000, height: 2000 }), 1);
	assert.equal(scaleOf(2, wide, { width: 500, height: 720 }), 2);
});

it("reads what is typed as an address", () => {
	assert.equal(addressOf(" example.com/a "), "https://example.com/a");
	assert.equal(addressOf("localhost:3000"), "http://localhost:3000");
	assert.equal(addressOf("http://x.test"), "http://x.test");
});
