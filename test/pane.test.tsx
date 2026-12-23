import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { fireEvent } from "@testing-library/dom";
import type { PaneInput, PaneState } from "../contract.ts";
import { ArdiaPane, addressOf, type Calls } from "../pane.tsx";
import { Screen } from "../screen.tsx";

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

function open(made: Partial<Calls> = {}) {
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
		...made,
	};
	page.render(<ArdiaPane calls={calls} />);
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
	assert.equal(work.querySelector("img")?.getAttribute("src"), "data:image/png;base64,AA==");
	await page.user.type(box, "pull");
	assert.equal(page.screen.queryByRole("region", { name: "Home" }), null);
	await page.user.click(page.screen.getByText("Pull requests"));
	await page.user.clear(box);
	await page.user.type(box, "example.com{Enter}");
	await page.user.selectOptions(page.screen.getByRole("combobox", { name: "Profile for a new tab" }), "Work");
	await page.user.type(box, "/b{Enter}");
	assert.deepEqual(called, [
		["bind", "", { tab: "t1" }],
		["bind", "", { url: "https://example.com", profile: "p1" }],
		["bind", "", { url: "https://example.com/b", profile: "p2" }],
	]);
});

it("shows who has control, takes and hands it back, and says why nothing shows", async () => {
	const { called } = open();
	const tab = {
		host: "",
		title: "A",
		url: "https://a.test/",
		control: "shared",
		agentBusy: true,
		view: "live",
	} as const;
	await push({ hosts: [], tab });
	await page.screen.findByText("Pi is using this tab");
	await page.user.click(page.screen.getByRole("button", { name: "Take control" }));
	await push({ hosts: [], tab: { ...tab, agentBusy: false, control: "you" } });
	await page.user.click(await page.screen.findByRole("button", { name: "Hand back to Pi" }));
	await push({ hosts: [], tab: { ...tab, view: "closed" } });
	await page.screen.findByText("This tab was closed in Ardia.");
	await page.user.click(page.screen.getByRole("button", { name: "Unbind" }));
	assert.deepEqual(called, [
		["press", "take"],
		["press", "handBack"],
		["press", "unbind"],
	]);
});

it("maps the mouse to the web page's pixels, and keys, chords and paste to its focus", async () => {
	const sent: PaneInput[] = [];
	const canvas = { current: null as HTMLCanvasElement | null };
	page.render(
		<Screen canvas={canvas} size={{ current: { width: 1000, height: 800 } }} send={(input) => sent.push(input)} />,
	);
	const surface = await page.screen.findByRole("application");
	// React's effects of the first commit: the wheel's listener.
	await new Promise((resolve) => setImmediate(resolve));
	canvas.current!.getBoundingClientRect = () => new DOMRect(10, 20, 500, 400);
	fireEvent.mouseDown(surface, { clientX: 60, clientY: 120, detail: 2 });
	fireEvent.mouseUp(surface, { clientX: 9999, clientY: 0 });
	fireEvent.wheel(surface, { clientX: 10, clientY: 20, deltaY: 3, deltaMode: 1 });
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

it("reads what is typed as an address", () => {
	assert.equal(addressOf(" example.com/a "), "https://example.com/a");
	assert.equal(addressOf("localhost:3000"), "http://localhost:3000");
	assert.equal(addressOf("http://x.test"), "http://x.test");
});
