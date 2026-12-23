import { type KeyboardEvent, type MouseEvent, type RefObject, useEffect, useEffectEvent, useRef } from "react";
import type { PaneInput } from "./contract.ts";
import styles from "./pane.module.css";

type Props = {
	canvas: RefObject<HTMLCanvasElement | null>;
	size: RefObject<{ width: number; height: number }>;
	send: (input: PaneInput) => void;
};

const BUTTONS = ["left", "middle", "right"] as const;
const LONE_MODIFIERS = ["Shift", "Control", "Alt", "Meta", "Dead", "Process", "Unidentified"];

type Modifiers = { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean };
function modifiersOf(event: Modifiers): number {
	return (event.altKey ? 1 : 0) + (event.ctrlKey ? 2 : 0) + (event.metaKey ? 4 : 0) + (event.shiftKey ? 8 : 0);
}

/** The live tab: a picture of it that takes the mouse, the wheel and the keyboard. */
export function Screen({ canvas, size, send }: Props) {
	const surface = useRef<HTMLDivElement>(null);
	const pressed = useRef(false);
	function at(event: { clientX: number; clientY: number }) {
		const box = canvas.current!.getBoundingClientRect();
		const { width, height } = size.current;
		const within = (offset: number, shown: number, real: number) =>
			Math.max(0, Math.min(real - 1, Math.round((offset * real) / (shown || 1))));
		return {
			x: within(event.clientX - box.left, box.width, width),
			y: within(event.clientY - box.top, box.height, height),
		};
	}
	function mouse(event: MouseEvent, eventType: "mousePressed" | "mouseReleased" | "mouseMoved") {
		if (size.current.width === 0) return;
		const moving = eventType === "mouseMoved";
		send({
			type: "input_mouse",
			eventType,
			...at(event),
			button: moving && !pressed.current ? "none" : (BUTTONS[event.button] ?? "left"),
			clickCount: moving ? 0 : event.detail || 1,
			modifiers: modifiersOf(event),
		});
	}
	// React's wheel listeners are passive: the pane itself would scroll along.
	const wheel = useEffectEvent((event: WheelEvent) => {
		event.preventDefault();
		if (size.current.width === 0) return;
		const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? size.current.height : 1;
		send({
			type: "input_mouse",
			eventType: "mouseWheel",
			...at(event),
			button: "none",
			deltaX: event.deltaX * unit,
			deltaY: event.deltaY * unit,
			modifiers: modifiersOf(event),
		});
	});
	useEffect(() => {
		const element = surface.current!;
		const listener = (event: WheelEvent) => wheel(event);
		element.addEventListener("wheel", listener, { passive: false });
		return () => element.removeEventListener("wheel", listener);
	}, []);
	function keyboard(event: KeyboardEvent, eventType: "keyDown" | "keyUp") {
		const { key } = event;
		if (event.nativeEvent.isComposing || LONE_MODIFIERS.includes(key)) return;
		const chord = event.ctrlKey || event.metaKey;
		// The paste event brings the text.
		if (chord && key.toLowerCase() === "v") return;
		event.preventDefault();
		event.stopPropagation();
		if (chord) {
			// Ardia's own command knows each system's editing keys (select all, copy, undo).
			if (eventType === "keyDown") {
				const parts = [event.ctrlKey && "Control", event.metaKey && "Meta", event.altKey && "Alt"];
				send({ type: "chord", key: [...parts, event.shiftKey && "Shift", key].filter(Boolean).join("+") });
			}
			return;
		}
		const text = key === "Enter" ? "\r" : [...key].length === 1 ? key : undefined;
		send({
			type: "input_keyboard",
			eventType,
			key,
			code: event.code,
			...(eventType === "keyDown" && text !== undefined ? { text } : {}),
			windowsVirtualKeyCode: event.keyCode,
			modifiers: modifiersOf(event),
		});
	}
	return (
		<div
			ref={surface}
			className={styles.screen}
			role="application"
			aria-label="Live Ardia tab"
			// biome-ignore lint/a11y/noNoninteractiveTabindex: the live page takes the keyboard here.
			tabIndex={0}
			onMouseDown={(event) => {
				event.preventDefault();
				event.currentTarget.focus({ preventScroll: true });
				pressed.current = true;
				mouse(event, "mousePressed");
			}}
			onMouseUp={(event) => {
				mouse(event, "mouseReleased");
				pressed.current = false;
			}}
			onMouseMove={(event) => mouse(event, "mouseMoved")}
			onMouseLeave={(event) => {
				// A drag that leaves the picture would stay held down in the page.
				if (pressed.current) mouse(event, "mouseReleased");
				pressed.current = false;
			}}
			onContextMenu={(event) => event.preventDefault()}
			onKeyDown={(event) => keyboard(event, "keyDown")}
			onKeyUp={(event) => keyboard(event, "keyUp")}
			onPaste={(event) => {
				event.preventDefault();
				const text = event.clipboardData.getData("text/plain");
				if (text) send({ type: "paste", text });
			}}
		>
			<canvas ref={canvas} width={0} height={0} />
		</div>
	);
}
