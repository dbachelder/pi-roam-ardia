import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { PaneInput, PaneState } from "./contract.ts";

const RETRY_MS = 1500;

/** The pane's connection: the state as pushed, frames drawn on `canvas`, and `send` for input. */
export function useLive(attach: () => Promise<string>) {
	const canvas = useRef<HTMLCanvasElement>(null);
	const socket = useRef<WebSocket>(undefined);
	/** The web page's size in its own CSS pixels: what input positions are in. */
	const [size, setSize] = useState({ width: 0, height: 0 });
	const [state, setState] = useState<PaneState>();
	const [error, setError] = useState("");
	const address = useEffectEvent(attach);
	useEffect(() => {
		let closed = false;
		let timer: ReturnType<typeof setTimeout>;
		const again = () => {
			clearTimeout(timer);
			if (!closed) timer = setTimeout(() => void open(), RETRY_MS);
		};
		async function open() {
			// A page in the background needs no picture; it connects once it is looked at.
			if (document.hidden) return;
			try {
				const url = new URL(await address(), location.href);
				if (closed) return;
				url.protocol = url.protocol.replace("http", "ws");
				const next = new WebSocket(url);
				next.binaryType = "arraybuffer";
				socket.current = next;
				let drawing = Promise.resolve();
				next.onmessage = ({ data }) => {
					if (typeof data === "string") {
						setError("");
						setState(JSON.parse(data));
						return;
					}
					drawing = drawing
						.then(() => draw(data as ArrayBuffer, canvas.current))
						.then((drawn) =>
							setSize((was) => (was.width === drawn.width && was.height === drawn.height ? was : drawn)),
						)
						.catch(() => {})
						.then(() => {
							if (next.readyState === WebSocket.OPEN) next.send(JSON.stringify({ type: "ack" }));
						});
				};
				next.onclose = again;
			} catch (reason) {
				if (closed) return;
				setError(reason instanceof Error ? reason.message : String(reason));
				again();
			}
		}
		function visible() {
			if (document.hidden) socket.current?.close();
			else if (socket.current?.readyState !== WebSocket.OPEN) again();
		}
		document.addEventListener("visibilitychange", visible);
		void open();
		return () => {
			closed = true;
			clearTimeout(timer);
			document.removeEventListener("visibilitychange", visible);
			socket.current?.close();
		};
	}, []);
	function send(input: PaneInput) {
		if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(JSON.stringify(input));
	}
	return { canvas, size, state, error, send };
}

/** Draws one frame message: the page's width and height as 16-bit numbers, then a picture. Answers that size. */
async function draw(data: ArrayBuffer, canvas: HTMLCanvasElement | null) {
	const head = new DataView(data);
	const bytes = new Uint8Array(data, 4);
	const type = bytes[0] === 0xff ? "image/jpeg" : "image/webp";
	const picture = await createImageBitmap(new Blob([bytes], { type }));
	if (canvas) {
		if (canvas.width !== picture.width) canvas.width = picture.width;
		if (canvas.height !== picture.height) canvas.height = picture.height;
		canvas.getContext("2d")?.drawImage(picture, 0, 0);
	}
	picture.close();
	return { width: head.getUint16(0), height: head.getUint16(2) };
}
