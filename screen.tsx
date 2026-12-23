import {
	type KeyboardEvent,
	type MouseEvent,
	type RefObject,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useRef,
} from "react";
import type { PaneInput } from "./contract.ts";
import styles from "./pane.module.css";

type Props = {
	canvas: RefObject<HTMLCanvasElement | null>;
	/** The web page's, in its own pixels. */
	size: { readonly width: number; readonly height: number };
	/** How large it shows. */
	scale: number;
	/** The person pinched, or turned the wheel with Control held. */
	onZoom: (scale: number) => void;
	/** The room there is for the picture, scrollbars left out. */
	onRoom: (room: { width: number; height: number }) => void;
	/** The mouse pointer the page wants. */
	cursor?: string;
	send: (input: PaneInput) => void;
};

const BUTTONS = ["left", "middle", "right"] as const;
const LONE_MODIFIERS = ["Shift", "Control", "Alt", "Meta", "Dead", "Process", "Unidentified"];

type Modifiers = { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean };
function modifiersOf(event: Modifiers): number {
	return (event.altKey ? 1 : 0) + (event.ctrlKey ? 2 : 0) + (event.metaKey ? 4 : 0) + (event.shiftKey ? 8 : 0);
}

/**
 * The live tab: a picture of it that takes the mouse, the wheel and the keyboard. Where the picture is larger than the
 * pane, the wheel moves it first, and the page once the picture is at its edge.
 */
export function Screen({ canvas, size, scale, onZoom, onRoom, cursor, send }: Props) {
	const surface = useRef<HTMLDivElement>(null);
	const pressed = useRef(false);
	function at(event: { clientX: number; clientY: number }) {
		const box = canvas.current!.getBoundingClientRect();
		const { width, height } = size;
		const within = (offset: number, shown: number, real: number) =>
			Math.max(0, Math.min(real - 1, Math.round((offset * real) / (shown || 1))));
		return {
			x: within(event.clientX - box.left, box.width, width),
			y: within(event.clientY - box.top, box.height, height),
		};
	}
	function mouse(event: MouseEvent, eventType: "mousePressed" | "mouseReleased" | "mouseMoved") {
		if (size.width === 0) return;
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
	const room = useEffectEvent(onRoom);
	useLayoutEffect(() => {
		const element = surface.current!;
		const measure = () => room({ width: element.clientWidth, height: element.clientHeight });
		measure();
		const watching = new ResizeObserver(measure);
		watching.observe(element);
		return () => watching.disconnect();
	}, []);
	/** The point of the pane that stays where it is while zooming; its middle, unless the mouse says otherwise. */
	const anchor = useRef<{ x: number; y: number }>(undefined);
	const shown = useRef({ scale, zoomable: false });
	useLayoutEffect(() => {
		const element = surface.current!;
		const was = shown.current;
		shown.current = { scale, zoomable: size.width > 0 };
		const { x, y } = anchor.current ?? { x: element.clientWidth / 2, y: element.clientHeight / 2 };
		anchor.current = undefined;
		// The first picture starts at its top left.
		if (!was.zoomable || was.scale === scale) return;
		element.scrollLeft = ((element.scrollLeft + x) * scale) / was.scale - x;
		element.scrollTop = ((element.scrollTop + y) * scale) / was.scale - y;
	}, [scale, size]);
	// React's wheel listeners are passive: the pane itself would scroll along.
	const wheel = useEffectEvent((event: WheelEvent) => {
		event.preventDefault();
		if (size.width === 0) return;
		const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? size.height : 1;
		const element = surface.current!;
		// A pinch on a trackpad comes as the wheel with Control.
		if (event.ctrlKey) {
			const box = element.getBoundingClientRect();
			anchor.current = { x: event.clientX - box.left, y: event.clientY - box.top };
			// A notch of a mouse's wheel is a tenth, a pinch follows the fingers.
			const turn = Math.max(-10, Math.min(10, event.deltaY * unit));
			onZoom(scale * Math.exp(-turn / 100));
			return;
		}
		const { scrollLeft, scrollTop } = element;
		element.scrollLeft += event.deltaX * unit;
		element.scrollTop += event.deltaY * unit;
		// The picture takes a turn whole: what is left of it at the edge would jolt the page.
		const deltaX = element.scrollLeft === scrollLeft ? event.deltaX * unit : 0;
		const deltaY = element.scrollTop === scrollTop ? event.deltaY * unit : 0;
		if (deltaX === 0 && deltaY === 0) return;
		send({
			type: "input_mouse",
			eventType: "mouseWheel",
			...at(event),
			button: "none",
			deltaX,
			deltaY,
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
				// Beside the picture, or on a scrollbar.
				if (event.target !== canvas.current) return;
				event.preventDefault();
				event.currentTarget.focus({ preventScroll: true });
				pressed.current = true;
				mouse(event, "mousePressed");
			}}
			onMouseUp={(event) => {
				if (pressed.current) mouse(event, "mouseReleased");
				pressed.current = false;
			}}
			onMouseMove={(event) => {
				if (pressed.current || event.target === canvas.current) mouse(event, "mouseMoved");
			}}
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
			<canvas
				ref={canvas}
				width={0}
				height={0}
				style={{ cursor, width: Math.floor(size.width * scale), height: Math.floor(size.height * scale) }}
			/>
		</div>
	);
}
