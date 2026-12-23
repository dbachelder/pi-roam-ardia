import type { PaneInput } from "./contract.ts";

const LONE_MODIFIERS = ["Shift", "Control", "Alt", "Meta", "Dead", "Process", "Unidentified"];

type Modifiers = { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean };
export function modifiersOf(event: Modifiers): number {
	return (event.altKey ? 1 : 0) + (event.ctrlKey ? 2 : 0) + (event.metaKey ? 4 : 0) + (event.shiftKey ? 8 : 0);
}

type Key = Modifiers & { key: string; code: string; keyCode: number };

/** A key as the web page gets it; none for a modifier alone, or for a paste, whose own event brings the text. */
export function keyInput(event: Key, eventType: "keyDown" | "keyUp"): PaneInput | "swallow" | undefined {
	const { key } = event;
	if (LONE_MODIFIERS.includes(key)) return undefined;
	if (event.ctrlKey || event.metaKey) {
		if (key.toLowerCase() === "v") return undefined;
		// Ardia's own command knows each system's editing keys (select all, copy, undo).
		if (eventType === "keyUp") return "swallow";
		const parts = [event.ctrlKey && "Control", event.metaKey && "Meta", event.altKey && "Alt"];
		return { type: "chord", key: [...parts, event.shiftKey && "Shift", key].filter(Boolean).join("+") };
	}
	const text = key === "Enter" ? "\r" : [...key].length === 1 ? key : undefined;
	return {
		type: "input_keyboard",
		eventType,
		key,
		code: event.code,
		...(eventType === "keyDown" && text !== undefined ? { text } : {}),
		windowsVirtualKeyCode: event.keyCode,
		modifiers: modifiersOf(event),
	};
}

/** What turns the text `before` into `after`, for a page whose caret is at its end: a phone's keyboard tells no more. */
export function typed(before: string, after: string): PaneInput[] {
	let same = 0;
	while (same < before.length && before[same] === after[same]) same++;
	// Not in the middle of an emoji.
	if (/[\uD800-\uDBFF]/.test(before[same - 1] ?? "")) same--;
	const deleted = [...before.slice(same)].length;
	const inputs: PaneInput[] = [];
	const press = (key: string, keyCode: number) => {
		const none = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, code: "" };
		for (const eventType of ["keyDown", "keyUp"] as const)
			inputs.push(keyInput({ ...none, key, keyCode }, eventType) as PaneInput);
	};
	// Ardia drops a live view with 32 inputs waiting: many go as commands, which wait for each other.
	for (let i = 0; i < deleted; i++)
		if (deleted > 8) inputs.push({ type: "chord", key: "Backspace" });
		else press("Backspace", 8);
	after
		.slice(same)
		.split("\n")
		.forEach((text, line) => {
			if (line > 0) press("Enter", 13);
			if (text.length > 1) inputs.push({ type: "paste", text });
			if (text.length === 1) press(text, /[a-z0-9 ]/i.test(text) ? text.toUpperCase().charCodeAt(0) : 0);
		});
	return inputs;
}
