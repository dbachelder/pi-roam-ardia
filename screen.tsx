import {
	type KeyboardEvent,
	type MouseEvent,
	type RefObject,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useRef,
} from "react";
import type { PaneInput, Picked } from "./contract.ts";
import { keyInput, modifiersOf } from "./keys.ts";
import styles from "./pane.module.css";
import { type Point, useTouch } from "./touch.ts";
import { clampZoom } from "./zoom.tsx";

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
	/** While the person picks an element to comment on: a click says where, and does nothing in the page. */
	onPick?: (at: Point) => void;
	/** The element picked. */
	outline?: Picked["region"];
};

const BUTTONS = ["left", "middle", "right"] as const;
/**
 * The live tab: a picture of it that takes the mouse, the wheel, fingers and the keyboard. Where the picture is larger than the
 * pane, the wheel moves it first, and the page once the picture is at its edge.
 */
export function Screen({ canvas, size, scale, onZoom, onRoom, cursor, send, onPick, outline }: Props) {
	const surface = useRef<HTMLDivElement>(null);
	const pressed = useRef(false);
	/** Element picked or being picked: the page takes no clicks and keys. */
	const picking = onPick !== undefined || outline !== undefined;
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
	/** Zooming, what was at `from` in the pane goes to `to`; its middle stays, unless the mouse or fingers say otherwise. */
	const anchor = useRef<{ from: Point; to: Point }>(undefined);
	const shown = useRef({ scale, zoomable: false });
	/** Fingers have scrolled the page itself, not just the picture. */
	const turned = useRef(false);
	/** The scale fingers have asked for by now. */
	const scaling = useRef(scale);
	useLayoutEffect(() => {
		const element = surface.current!;
		const was = shown.current;
		shown.current = { scale, zoomable: size.width > 0 };
		scaling.current = scale;
		const middle = { x: element.clientWidth / 2, y: element.clientHeight / 2 };
		const { from, to } = anchor.current ?? { from: middle, to: middle };
		anchor.current = undefined;
		// The first picture starts at its top left.
		if (!was.zoomable || was.scale === scale) return;
		element.scrollLeft = ((element.scrollLeft + from.x) * scale) / was.scale - to.x;
		element.scrollTop = ((element.scrollTop + from.y) * scale) / was.scale - to.y;
	}, [scale, size]);
	function inPane(point: Point): Point {
		const box = surface.current!.getBoundingClientRect();
		return { x: point.x - box.left, y: point.y - box.top };
	}
	function turn(where: Point, deltaX: number, deltaY: number, modifiers: number) {
		if (deltaX === 0 && deltaY === 0) return;
		const page = at({ clientX: where.x, clientY: where.y });
		send({ type: "input_mouse", eventType: "mouseWheel", ...page, button: "none", deltaX, deltaY, modifiers });
	}
	// React's wheel listeners are passive: the pane itself would scroll along.
	const wheel = useEffectEvent((event: WheelEvent) => {
		event.preventDefault();
		if (size.width === 0) return;
		const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? size.height : 1;
		const element = surface.current!;
		// A pinch on a trackpad comes as the wheel with Control.
		if (event.ctrlKey) {
			const mouse = inPane({ x: event.clientX, y: event.clientY });
			anchor.current = { from: mouse, to: mouse };
			// A notch of a mouse's wheel is a tenth, a pinch follows the fingers.
			const notch = Math.max(-10, Math.min(10, event.deltaY * unit));
			onZoom(scale * Math.exp(-notch / 100));
			return;
		}
		const { scrollLeft, scrollTop } = element;
		element.scrollLeft += event.deltaX * unit;
		element.scrollTop += event.deltaY * unit;
		// The picture takes a turn whole: what is left of it at the edge would jolt the page.
		const deltaX = element.scrollLeft === scrollLeft ? event.deltaX * unit : 0;
		const deltaY = element.scrollTop === scrollTop ? event.deltaY * unit : 0;
		turn({ x: event.clientX, y: event.clientY }, deltaX, deltaY, modifiersOf(event));
	});
	useEffect(() => {
		const element = surface.current!;
		const listener = (event: WheelEvent) => wheel(event);
		element.addEventListener("wheel", listener, { passive: false });
		return () => element.removeEventListener("wheel", listener);
	}, []);
	function keyboard(event: KeyboardEvent, eventType: "keyDown" | "keyUp") {
		if (event.nativeEvent.isComposing || picking) return;
		const input = keyInput(event, eventType);
		if (input === undefined) return;
		event.preventDefault();
		event.stopPropagation();
		if (input !== "swallow") send(input);
	}
	/** The left button at a point of the browser, for a finger. */
	function finger(eventType: "mousePressed" | "mouseReleased" | "mouseMoved", { x, y }: Point) {
		if (picking || size.width === 0) return;
		const clickCount = eventType === "mouseMoved" ? 0 : 1;
		const page = at({ clientX: x, clientY: y });
		send({ type: "input_mouse", eventType, ...page, button: "left", clickCount, modifiers: 0 });
	}
	const touch = useTouch({
		inside: (target) => target === canvas.current,
		tap: (point) => {
			if (picking) return onPick?.(at({ clientX: point.x, clientY: point.y }));
			finger("mousePressed", point);
			finger("mouseReleased", point);
		},
		press: (phase, point) =>
			finger(phase === "down" ? "mousePressed" : phase === "up" ? "mouseReleased" : "mouseMoved", point),
		scroll: (start, delta) => {
			const element = surface.current!;
			const { scrollLeft, scrollTop } = element;
			element.scrollLeft -= delta.x;
			element.scrollTop -= delta.y;
			// What is left past the picture's edge moves the page, as far as the finger went.
			const past = (moved: number, wanted: number) =>
				moved !== 0 && Math.abs(wanted + moved) < 1 ? 0 : -(wanted + moved) / scale;
			const x = past(element.scrollLeft - scrollLeft, delta.x);
			const y = past(element.scrollTop - scrollTop, delta.y);
			if (x !== 0 || y !== 0) turned.current = true;
			turn(start, x, y, 0);
		},
		// A finger that has left hovers over nothing: the page's mouse would open what a link shows under it.
		rest: () => {
			if (!turned.current) return;
			turned.current = false;
			const away = { x: -1, y: -1, button: "none", clickCount: 0, modifiers: 0 } as const;
			send({ type: "input_mouse", eventType: "mouseMoved", ...away });
		},
		pinch: (from, to, ratio) => {
			const wanted = clampZoom(scaling.current * ratio);
			const element = surface.current!;
			if (wanted === scaling.current) {
				element.scrollLeft += from.x - to.x;
				element.scrollTop += from.y - to.y;
				return;
			}
			scaling.current = wanted;
			// Several steps may come before the picture is drawn at the new scale.
			anchor.current = { from: anchor.current?.from ?? inPane(from), to: inPane(to) };
			onZoom(wanted);
		},
	});
	return (
		<div
			ref={surface}
			className={styles.screen}
			role="application"
			aria-label="Live Ardia tab"
			data-picking={onPick !== undefined || undefined}
			// biome-ignore lint/a11y/noNoninteractiveTabindex: the live page takes the keyboard here.
			tabIndex={0}
			onMouseDown={(event) => {
				// Beside the picture, or on a scrollbar.
				if (event.target !== canvas.current) return;
				event.preventDefault();
				event.currentTarget.focus({ preventScroll: true });
				if (picking) return onPick?.(at(event));
				pressed.current = true;
				mouse(event, "mousePressed");
			}}
			onMouseUp={(event) => {
				if (pressed.current) mouse(event, "mouseReleased");
				pressed.current = false;
			}}
			onMouseMove={(event) => {
				if (!picking && (pressed.current || event.target === canvas.current)) mouse(event, "mouseMoved");
			}}
			onMouseLeave={(event) => {
				// A drag that leaves the picture would stay held down in the page.
				if (pressed.current) mouse(event, "mouseReleased");
				pressed.current = false;
			}}
			{...touch}
			onContextMenu={(event) => event.preventDefault()}
			onKeyDown={(event) => keyboard(event, "keyDown")}
			onKeyUp={(event) => keyboard(event, "keyUp")}
			onPaste={(event) => {
				event.preventDefault();
				if (picking) return;
				const text = event.clipboardData.getData("text/plain");
				if (text) send({ type: "paste", text });
			}}
		>
			<div
				className={styles.picture}
				style={{ width: Math.floor(size.width * scale), height: Math.floor(size.height * scale) }}
			>
				<canvas ref={canvas} width={0} height={0} style={{ cursor: picking ? "crosshair" : cursor }} />
				{outline && (
					<div
						className={styles.outline}
						style={{
							left: outline.x * scale,
							top: outline.y * scale,
							width: outline.width * scale,
							height: outline.height * scale,
						}}
					/>
				)}
			</div>
		</div>
	);
}
