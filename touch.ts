// Fingers on the live picture. Adapted from Mario Zechner's fork of pi-roam-browser (see NOTICE-pi-roam-browser); here
// the pane scrolls and scales the picture itself.

import { type PointerEvent, useEffect, useRef } from "react";

export type Point = { readonly x: number; readonly y: number };

type Scroll = { kind: "scroll"; start: Point; last: Point; time: number; velocity: Point };
type Pinch = { kind: "pinch"; middle: Point; distance: number };
type Gesture =
	| { kind: "none" }
	// One finger that has not moved: a tap when it lifts, a held mouse button after a while.
	| { kind: "tap"; start: Point; timer: ReturnType<typeof setTimeout> }
	| { kind: "press"; last: Point }
	| Scroll
	| Pinch;

const SLOP = 10;
const HOLD_MS = 450;
/** A lifted finger's speed (pixels per ms) that keeps the page moving, how fast that fades, and when it is over. */
const FLING_SPEED = 0.3;
const FLING_FADE_MS = 325;
const FLING_END = 0.03;

type Options = {
	/** Whether a finger there is on the picture. */
	inside: (target: EventTarget) => boolean;
	tap: (at: Point) => void;
	/** The mouse button held down by a resting finger, then dragged. */
	press: (phase: "down" | "move" | "up", at: Point) => void;
	/** Moves what is shown by `delta`; `start` is where the finger went down. */
	scroll: (start: Point, delta: Point) => void;
	/** The scrolling is over, coasting included. */
	rest: () => void;
	/** What was under `from` goes under `to`, `ratio` times as large. */
	pinch: (from: Point, to: Point, ratio: number) => void;
};

/** Tap to click, drag to scroll, hold then drag for the mouse button, pinch to zoom. Points are the browser's. */
export function useTouch({ inside, tap, press, scroll, rest, pinch }: Options) {
	const fingers = useRef(new Map<number, Point>());
	const gesture = useRef<Gesture>({ kind: "none" });
	const fling = useRef(0);
	const latest = useRef({ scroll, rest });
	latest.current = { scroll, rest };

	useEffect(() => {
		// A touch anywhere stops a coasting page, as on a phone.
		const stop = () => cancelAnimationFrame(fling.current);
		window.addEventListener("pointerdown", stop, true);
		return () => {
			window.removeEventListener("pointerdown", stop, true);
			stop();
			if (gesture.current.kind === "tap") clearTimeout(gesture.current.timer);
		};
	}, []);

	function coast(start: Point, velocity: Point) {
		let previous = performance.now();
		let { x, y } = velocity;
		function step(now: number) {
			const elapsed = Math.max(0, now - previous);
			previous = now;
			latest.current.scroll(start, { x: x * elapsed, y: y * elapsed });
			const fade = Math.exp(-elapsed / FLING_FADE_MS);
			x *= fade;
			y *= fade;
			if (Math.hypot(x, y) > FLING_END) fling.current = requestAnimationFrame(step);
			else latest.current.rest();
		}
		fling.current = requestAnimationFrame(step);
	}

	function scrollFrom(start: Point, last: Point, time: number): Scroll {
		return { kind: "scroll", start, last, time, velocity: { x: 0, y: 0 } };
	}

	function pinching(): Pinch {
		const [a, b] = [...fingers.current.values()] as [Point, Point];
		return {
			kind: "pinch",
			middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
			distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
		};
	}

	function down(event: PointerEvent<HTMLElement>) {
		if (event.pointerType !== "touch") return;
		// No mouse events for it afterwards.
		event.preventDefault();
		event.currentTarget.setPointerCapture?.(event.pointerId);
		const at = { x: event.clientX, y: event.clientY };
		fingers.current.set(event.pointerId, at);
		const now = gesture.current;
		if (fingers.current.size === 1) {
			if (!inside(event.target)) {
				gesture.current = { kind: "none" };
				return;
			}
			const timer = setTimeout(() => {
				press("down", at);
				gesture.current = { kind: "press", last: at };
			}, HOLD_MS);
			gesture.current = { kind: "tap", start: at, timer };
		} else if (fingers.current.size === 2) {
			if (now.kind === "tap") clearTimeout(now.timer);
			if (now.kind === "press") press("up", now.last);
			gesture.current = pinching();
		}
	}

	function move(event: PointerEvent<HTMLElement>) {
		if (!fingers.current.has(event.pointerId)) return;
		const at = { x: event.clientX, y: event.clientY };
		fingers.current.set(event.pointerId, at);
		const now = gesture.current;
		switch (now.kind) {
			case "none":
				return;
			case "tap":
				if (Math.hypot(at.x - now.start.x, at.y - now.start.y) < SLOP) return;
				clearTimeout(now.timer);
				gesture.current = scrollFrom(now.start, at, event.timeStamp);
				return;
			case "press":
				press("move", at);
				gesture.current = { kind: "press", last: at };
				return;
			case "scroll": {
				const delta = { x: at.x - now.last.x, y: at.y - now.last.y };
				const elapsed = Math.max(1, event.timeStamp - now.time);
				const velocity = {
					x: 0.6 * (delta.x / elapsed) + 0.4 * now.velocity.x,
					y: 0.6 * (delta.y / elapsed) + 0.4 * now.velocity.y,
				};
				gesture.current = { ...now, last: at, time: event.timeStamp, velocity };
				scroll(now.start, delta);
				return;
			}
			case "pinch": {
				const next = pinching();
				gesture.current = next;
				pinch(now.middle, next.middle, next.distance / now.distance);
			}
		}
	}

	function lift(event: PointerEvent<HTMLElement>, cancelled: boolean) {
		if (!fingers.current.delete(event.pointerId)) return;
		const now = gesture.current;
		if (now.kind === "pinch" && fingers.current.size > 0) {
			// The finger left behind keeps moving the page.
			const [rest] = [...fingers.current.values()] as [Point];
			gesture.current = fingers.current.size > 1 ? pinching() : scrollFrom(rest, rest, event.timeStamp);
			return;
		}
		if (fingers.current.size > 0) return;
		gesture.current = { kind: "none" };
		if (now.kind === "tap") {
			clearTimeout(now.timer);
			if (!cancelled) tap(now.start);
		} else if (now.kind === "press") press("up", now.last);
		else if (now.kind === "scroll") {
			// A finger that rested before it lifted means stop.
			const moving = event.timeStamp - now.time < 60 && Math.hypot(now.velocity.x, now.velocity.y) > FLING_SPEED;
			if (moving && !cancelled) coast(now.start, now.velocity);
			else rest();
		}
	}

	return {
		onPointerDown: down,
		onPointerMove: move,
		onPointerUp: (event: PointerEvent<HTMLElement>) => lift(event, false),
		onPointerCancel: (event: PointerEvent<HTMLElement>) => lift(event, true),
	};
}
