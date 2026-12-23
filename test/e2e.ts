// The shared tab against a real Ardia: PI_ROAM_ARDIA_CLI names an `ardia` command of a throwaway one, and
// ARDIA_TEST_URL a page with a button #b (its text becomes "clicked true") and a text field #i.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { Place } from "../contract.ts";
import { here, throughRoam } from "../link.ts";
import { Machine } from "../machine.ts";
import type { SharedTab } from "../shared-tab.ts";
import { Shares } from "../shares.ts";
import { roamHost } from "./roam-host.ts";

const url = process.env.ARDIA_TEST_URL ?? "http://127.0.0.1:8931/";
/** Where that Ardia runs: `ssh:` and a host, or this machine. */
const host = process.env.ARDIA_TEST_AT ?? "this-device";
const cli = process.env.PI_ROAM_ARDIA_CLI;
/** With ARDIA_TEST_ROAM set, programs run as on another of Pi Roam's machines, through its daemon. */
const roam = process.env.ARDIA_TEST_ROAM ? roamHost() : undefined;
class TestShares extends Shares {
	constructor() {
		super(folder, async () => "here", cli);
	}
	override machine(session: SessionId, at: Place): Machine {
		if (!roam) return super.machine(session, at);
		// Its ports are this machine's already; machine.test.ts carries one.
		return new Machine(at, { ...throughRoam(roam.host), forward: here.forward }, cli);
	}
}
const session = "e2e" as SessionId;
let folder: string;
let shares: Shares;
let tab: SharedTab;
let frames = 0;
let unwatch = () => {};

async function until(what: string, check: () => boolean | Promise<boolean>) {
	const end = Date.now() + 10_000;
	while (Date.now() < end) {
		if (await check()) return;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	assert.fail(`timed out: ${what} (${JSON.stringify(tab?.tab)})`);
}

const snapshot = async () => ((await tab.agent("snapshot", {})) as { snapshot: string }).snapshot;
const refOf = (text: string, role: string) => `@${new RegExp(`${role}.*?ref=(e\\d+)`).exec(text)?.[1]}`;

before(async () => {
	folder = mkdtempSync(join(tmpdir(), "ardia-e2e-"));
	shares = new TestShares();
	await shares.bind(session, host, { url });
	tab = shares.get(session);
	unwatch = tab.watch({ state: () => {}, frame: () => frames++ });
	await until("live", () => tab.tab.view === "live" && frames > 0);
});
after(async () => {
	unwatch();
	await shares.close();
	roam?.close();
	rmSync(folder, { recursive: true, force: true });
});

it("streams the tab and lets the agent read, click, fill and take a picture", async () => {
	const seen = await snapshot();
	const clicked = JSON.stringify(await tab.agent("click", { target: refOf(seen, "button") }));
	assert.match(clicked, /clicked/);
	await tab.agent("fill", { target: "#i", text: "--not a flag" });
	const { jpeg } = (await tab.agent("screenshot", {})) as { jpeg: string };
	assert.equal(jpeg.slice(0, 4), "/9j/");
	const before = frames;
	await until("more frames", () => frames > before + 10);
});

it("pauses the agent while the person uses the page, and only then", async () => {
	tab.input({ type: "input_mouse", eventType: "mouseMoved", x: 5, y: 5, button: "none", modifiers: 0 });
	assert.equal(tab.tab.control, "shared");
	const waiting = tab.agent("wait", { milliseconds: 20_000 });
	await new Promise((resolve) => setTimeout(resolve, 300));
	for (const eventType of ["mousePressed", "mouseReleased"] as const)
		tab.input({ type: "input_mouse", eventType, x: 200, y: 320, button: "left", clickCount: 1, modifiers: 0 });
	assert.equal(tab.tab.control, "you");
	await assert.rejects(waiting, /taken control/);
	await assert.rejects(tab.agent("click", { target: "#b" }), /taken control/);
	assert.deepEqual(await tab.agent("status", {}), { title: tab.tab.title, url: tab.tab.url, control: "person" });
	tab.handBack();
	await tab.agent("click", { target: "#b" });
});

it("navigates in place and waits for the page", async () => {
	const at = (await tab.agent("navigate", { url: `${url}?second` })) as { url: string };
	assert.equal(at.url, `${url}?second`);
	assert.equal(((await tab.agent("back", {})) as { url: string }).url, url);
});

it("says when the tab is behind another one, and shows it again", async () => {
	const other = await tab.machine.open(`${url}?other`);
	await until("hidden", () => tab.tab.view === "hidden");
	await assert.rejects(tab.agent("click", { target: "#b" }), /Show in Ardia/);
	await tab.machine.call("run", { command: "selectTab", arg: tab.id }).catch(() => {});
	await tab.machine.call("apply", { ops: [{ op: "tab.close", tabs: [other] }] });
	await tab.machine.call("tabs.focus", { tab: tab.id }).catch(() => {});
	await until("live again", () => tab.tab.view === "live");
});

it("keeps the share over a restart, and leaves the tab open after unbind", async () => {
	unwatch();
	await shares.close();
	shares = new TestShares();
	tab = shares.get(session);
	assert.match(await snapshot(), /button/);
	const { id } = tab;
	await shares.unbind(session);
	assert.throws(() => shares.get(session), /No Ardia tab is shared/);
	assert.ok((await shares.machine(session, host).profiles()).flatMap(({ tabs }) => tabs).some((row) => row.id === id));
});

it("wakes a tab Ardia put to sleep, when picked and when used again", async () => {
	const machine = shares.machine(session, host);
	const id = await machine.open(`${url}?sleepy`);
	const sleep = async () => {
		// Only a tab behind another one may sleep.
		const front = await machine.open(`${url}?front`);
		await until("asleep", async () => {
			await machine.call("apply", { ops: [{ op: "tab.sleep", tabs: [id] }] }).catch(() => {});
			return ((await machine.call("tabs.get", { tab: id })) as { page: string }).page === "asleep";
		});
		return front;
	};
	const first = await sleep();
	await shares.bind(session, host, { tab: id });
	tab = shares.get(session);
	assert.match(await snapshot(), /button/);
	// Ardia keeps it awake while it is used; after a restart it may have slept.
	await shares.close();
	const second = await sleep();
	tab = shares.get(session);
	assert.match(await snapshot(), /button/);
	await shares.unbind(session);
	await machine.call("apply", { ops: [{ op: "tab.close", tabs: [id, first, second] }] });
});

it("reads the icons Ardia has, and passes any address on whole", async () => {
	const machine = shares.machine(session, host);
	const id = await machine.open(`${url}?a=it's%20"$(x)"&b=${"y".repeat(1500)}`);
	const icons = await machine.icons();
	assert.ok(icons.every(({ icon }) => /^data:image\/[a-z.+-]+;base64,/.test(icon)));
	await machine.call("apply", { ops: [{ op: "tab.close", tabs: [id] }] });
});

it("switches tabs: the old one stays open, control stays the person's, and a failed switch changes nothing", async () => {
	const machine = shares.machine(session, host);
	const [one, two] = [await machine.open(`${url}?one`), await machine.open(`${url}?two`)];
	await shares.bind(session, host, { tab: one });
	shares.get(session).take();
	await shares.bind(session, host, { tab: two });
	tab = shares.get(session);
	assert.deepEqual([tab.id, tab.tab.control], [two, "you"]);
	tab.handBack();
	assert.equal(((await tab.agent("status", {})) as { url: string }).url, `${url}?two`);
	await assert.rejects(shares.bind(session, host, { tab: "tab-gone" }));
	assert.equal(shares.get(session), tab);
	assert.match(await snapshot(), /button/);
	const open = (await machine.profiles()).flatMap(({ tabs }) => tabs.map(({ id }) => id));
	assert.ok(open.includes(one));
	await shares.unbind(session);
	await machine.call("apply", { ops: [{ op: "tab.close", tabs: [one, two] }] });
});

it("shares more tabs at once than Ardia lets sessions hold", async () => {
	const machine = shares.machine(session, host);
	const sessions = ["a", "b", "c", "d"].map((name) => `many-${name}` as SessionId);
	for (const each of sessions) await shares.bind(each, host, { url: `${url}?${each}` });
	for (const each of sessions)
		assert.match(((await shares.get(each).agent("status", {})) as { url: string }).url, new RegExp(each));
	const tabs = sessions.map((each) => shares.get(each).id);
	for (const each of sessions) await shares.unbind(each);
	await machine.call("apply", { ops: [{ op: "tab.close", tabs }] });
});

it("opens a tab while other programs take Ardia's connections", async () => {
	const machine = shares.machine(session, host);
	const others = Array.from({ length: 16 }, () => machine.call("tabs.list", {}));
	const opened = shares.bind("busy" as SessionId, host, { url: `${url}?busy` });
	await Promise.all([opened, ...others]);
	const tab = shares.get("busy" as SessionId).id;
	await shares.unbind("busy" as SessionId);
	await machine.call("apply", { ops: [{ op: "tab.close", tabs: [tab] }] });
});

it("says a closed tab is closed", async () => {
	await shares.bind(session, host, { url: `${url}?closing` });
	tab = shares.get(session);
	unwatch = tab.watch({ state: () => {}, frame: () => {} });
	await until("live", () => tab.tab.view === "live");
	await tab.machine.call("apply", { ops: [{ op: "tab.close", tabs: [tab.id] }] });
	await until("closed", () => tab.tab.view === "closed");
	// Its command session ended too: one left behind keeps one of Ardia's few connections.
	const left = await tab.machine.shell('exec "$1" browse session list', [process.env.PI_ROAM_ARDIA_CLI ?? "ardia"]);
	assert.doesNotMatch(left, /roam-/);
});
