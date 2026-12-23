import assert from "node:assert/strict";
import { it } from "node:test";
import type { PaneInput } from "../contract.ts";
import { Paced } from "../paced.ts";

type Mouse = Extract<PaneInput, { type: "input_mouse" }>;

it("joins close steps into the last place and the sum of the turns, in order, a click never waiting", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
	const sent: unknown[] = [];
	const paced = new Paced((input) => {
		const { eventType, x, deltaY } = input as Mouse;
		sent.push([eventType, x, deltaY]);
	});
	const push = (eventType: Mouse["eventType"], x: number, deltaY?: number) =>
		paced.push({ type: "input_mouse", eventType, x, y: 0, button: "none", modifiers: 0, deltaY });
	push("mouseWheel", 1, 5);
	push("mouseWheel", 2, 5);
	push("mouseWheel", 3, 7);
	assert.deepEqual(sent.splice(0), [["mouseWheel", 1, 5]]);
	t.mock.timers.tick(40);
	assert.deepEqual(sent.splice(0), [["mouseWheel", 3, 12]]);
	push("mouseMoved", 4);
	push("mouseMoved", 5);
	push("mousePressed", 6);
	assert.deepEqual(sent.splice(0), [
		["mouseMoved", 5, undefined],
		["mousePressed", 6, undefined],
	]);
	t.mock.timers.tick(40);
	assert.deepEqual(sent, []);
});
