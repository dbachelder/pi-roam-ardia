// The whole way in a real browser: Pi Roam's page with the pane, the live tab of a throwaway Ardia (see e2e.ts), and
// the agent's tools. Also needs CHROMIUM_BIN. Pictures of the pane go to $PI_ROAM_SHOTS.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { ids, openPage, owner, TEST_MODEL_PROVIDER, testHarness, within } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { pluginRoot } from "./plugin-root.ts";

const url = process.env.ARDIA_TEST_URL ?? "http://127.0.0.1:8931/";
const shots = process.env.PI_ROAM_SHOTS ?? "/tmp/ardia-shots";

it("shares a tab from the pane, shows it live, and the agent and the person take turns", async (t) => {
	mkdirSync(shots, { recursive: true });
	const { root, remove } = await pluginRoot();
	t.after(remove);
	const page = await openPage(
		{
			plugins: [root, TEST_MODEL_PROVIDER],
			as: owner,
			viewport: { width: 1440, height: 900, phone: false },
			allowWarnings: "the live view's socket closes with the test",
		},
		context,
	);
	t.after(() => page.close(context));
	const { browser, server } = page;
	const device = await server.host.root(async (ctx) => {
		const one = await ctx.get(OneThing, { kind: ThisDevice.name });
		return ids.thing(await until(one.thing, (id) => id !== "", within("This device", ctx)), ThisDevice);
	}, context);
	const harness = await testHarness(
		server,
		{ plugins: [root], location: { machine: device, folder: ids.folder(server.home) } },
		context,
	);
	t.after(() => harness.close(context));
	const tools = "tools.dbachelder__ardia__tools__";
	const run = async (code: string) => {
		harness.respond([
			fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("ok")]),
		]);
		await harness.ask("Use the tab", context);
		const result = harness.results().findLast((entry) => entry.tool === "codemode");
		assert.ok(result);
		return result;
	};
	const pi = await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		return things.pi({}, ctx);
	}, context);
	await page.open(`/w/${pi}/${harness.workspace}`);
	const button = (name: string) =>
		`[...document.querySelectorAll("button, [role=menuitem], [role=option]")].find((b) => [b.ariaLabel ?? "", b.textContent.trim()].some((text) => text.startsWith(${JSON.stringify(name)})))`;
	const press = async (name: string) => {
		await browser.wait(`${button(name)} !== undefined`);
		await browser.evaluate(`${button(name)}.setAttribute("data-e2e", "it")`);
		await browser.click("[data-e2e=it]");
		await browser.evaluate(`document.querySelector("[data-e2e=it]")?.removeAttribute("data-e2e")`);
	};
	const says = (text: string) => browser.wait(`document.body.innerText.includes(${JSON.stringify(text)})`);
	assert.match((await run(`return await ${tools}snapshot({});`)).text, /Ask the person to pick one/);
	await press("Add a view");
	await press("Ardia tab");
	await browser.wait(`document.querySelector("[aria-label^='Find a tab']") !== null`);
	await browser.wait(`!document.body.innerText.includes("Reading tabs")`);
	// The icons come after the list; a page Ardia has none for shows a globe.
	await new Promise((resolve) => setTimeout(resolve, 800));
	await browser.colorScheme("dark");
	await browser.screenshot(`${shots}/picker-dark.png`);
	await browser.colorScheme("light");
	await browser.screenshot(`${shots}/picker.png`);
	await browser.type("[aria-label^='Find a tab']", `${url}?page-e2e`);
	await press("New tab");
	await says("Shared with Pi");
	await browser.wait(`(document.querySelector("[aria-label='Live Ardia tab'] canvas")?.width ?? 0) > 0`);
	await browser.wait(`!document.body.innerText.includes("Connecting to the tab")`);
	await new Promise((resolve) => setTimeout(resolve, 500));
	await browser.screenshot(`${shots}/live.png`);

	const first = await run(`
		await ${tools}fill({ target: "#i", text: "typed by the agent" });
		const shot = await ${tools}screenshot({});
		image(shot);
		return { page: await ${tools}snapshot({}), jpeg: shot.data.slice(0, 4) };`);
	assert.equal(first.isError, false, first.text);
	// Ardia hides what a field holds.
	assert.match(first.text, /textbox .*: ••••/);
	assert.match(first.text, /\/9j\//);

	// The picture fills the pane; the wheel moves it to its edge, and only then is it the page's.
	const surface = "document.querySelector(\"[aria-label='Live Ardia tab']\")";
	const measured = async () =>
		JSON.parse(
			String(
				await browser.evaluate(
					`(() => { const s = ${surface}, c = s.firstElementChild; return JSON.stringify({ left: s.scrollLeft, most: s.scrollWidth - s.clientWidth, room: s.clientHeight, height: c.clientHeight, width: c.clientWidth }); })()`,
				),
			),
		) as { left: number; most: number; room: number; height: number; width: number };
	const filled = await measured();
	assert.ok(filled.most > 100 && Math.abs(filled.room - filled.height) <= 1, JSON.stringify(filled));
	const middle = await browser.box("[aria-label='Live Ardia tab']");
	const wheel = (deltaX: number, modifiers = 0, deltaY = 0) =>
		browser.call("Input.dispatchMouseEvent", {
			type: "mouseWheel",
			x: middle.x + middle.width / 2,
			y: middle.y + middle.height / 2,
			deltaX,
			deltaY,
			modifiers,
		});
	await wheel(100);
	await browser.wait(`${surface}.scrollLeft === 100`);
	await says("Shared with Pi");
	await browser.click("[aria-label='Zoom in']");
	await browser.wait(`${surface}.firstElementChild.clientWidth > ${filled.width}`);
	await browser.screenshot(`${shots}/zoomed.png`);
	await wheel(0, 2, 10);
	await browser.wait(`document.querySelector("[aria-label='Zoom']").selectedOptions[0].text === "90%"`);
	await browser.evaluate(
		`(() => { const s = document.querySelector("[aria-label='Zoom']"); s.value = "fit"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`,
	);
	await browser.wait(`${surface}.scrollWidth === ${surface}.clientWidth`);
	await browser.screenshot(`${shots}/fit.png`);
	await browser.evaluate(
		`(() => { const s = document.querySelector("[aria-label='Zoom']"); s.value = "fill"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`,
	);
	await browser.wait(`${surface}.firstElementChild.clientWidth >= ${filled.width - 2}`);
	await browser.evaluate(`${surface}.scrollLeft = 0`);

	// The pointer is the page's: over its heading's text, and beside it.
	const picture = await browser.box("[aria-label='Live Ardia tab'] canvas");
	for (const [x, wanted] of [
		[40, "text"],
		[380, "default"],
	] as const) {
		await browser.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: picture.x + x, y: picture.y + 30 });
		await browser.wait(`${surface}.firstElementChild.style.cursor === "${wanted}"`);
	}

	// The person clicks the page's button in the picture: control is theirs, the agent is refused until handed back.
	const box = await browser.box("[aria-label='Live Ardia tab'] canvas");
	const at = JSON.parse(
		String(
			await browser.evaluate(
				`JSON.stringify({ x: ${box.x} + 200 * ${box.width} / document.querySelector("[aria-label='Live Ardia tab'] canvas").width, y: ${box.y} + 230 * ${box.height} / document.querySelector("[aria-label='Live Ardia tab'] canvas").height })`,
			),
		),
	) as { x: number; y: number };
	for (const type of ["mousePressed", "mouseReleased"])
		await browser.call("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
	await says("Pi is paused");
	await browser.screenshot(`${shots}/yours.png`);
	const refused = await run(`return await ${tools}click({ target: "#b" });`);
	assert.match(refused.text, /taken control/);
	await press("Hand back to Pi");
	await says("Shared with Pi");
	assert.match((await run(`return await ${tools}snapshot({});`)).text, /clicked true/);
	// Another tab from the list over this one, and the picture follows.
	await browser.click("button[title='Switch to another tab']");
	await browser.wait(`document.querySelector("[aria-label^='Find a tab']") !== null`);
	await browser.wait(`document.querySelector("section li button") !== null`);
	await browser.screenshot(`${shots}/switch.png`);
	await browser.type("[aria-label^='Find a tab']", `${url}?second-e2e`);
	await browser.click("form button[type=submit]:not([inert] *)");
	await browser.wait(`document.querySelector("[aria-label^='Find a tab']") === null`);
	await browser.wait(`document.querySelector("[aria-label='Address']").value.endsWith("?second-e2e")`);
	await browser.wait(`document.querySelector("[aria-label='Live Ardia tab'] canvas").width > 0`);
	await browser.wait(`!document.body.innerText.includes("Connecting to the tab")`);
	await browser.screenshot(`${shots}/second.png`);
	await press("Unbind");
	await browser.wait(`document.querySelector("[aria-label^='Find a tab']") !== null`);
	assert.deepEqual(harness.errors, []);
});
