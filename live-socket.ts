// The pane's socket: state as JSON text, frames as binary (the page's width and height as two 16-bit numbers, then a
// JPEG or a WebP), input and acks back. A slow pane gets the newest frame when it has drawn the last ones, never a backlog.

import { checkValue, type SessionId } from "@earendil-works/pi-roam/v1";
import type { WebSocketHandle } from "@earendil-works/pi-roam/v1/server";
import { PaneInput } from "./contract.ts";
import type { SharedTab } from "./shared-tab.ts";
import type { Shares } from "./shares.ts";

const IN_FLIGHT = 3;
const CHECK_MS = 5000;
export const CLOSE_FORBIDDEN = 4403;

/** Serves one pane until its socket closes; `allowed` is asked again and again, and a refusal closes it. */
export function serveLive(
	socket: WebSocketHandle,
	session: SessionId,
	shares: Shares,
	allowed: () => Promise<void>,
): void {
	let tab: SharedTab | undefined;
	let unwatch = () => {};
	let flying = 0;
	let waiting: Buffer | undefined;
	const sendState = () => {
		if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(shares.state(session)));
	};
	const flush = () => {
		if (waiting === undefined || flying >= IN_FLIGHT || socket.readyState !== socket.OPEN) return;
		flying++;
		socket.send(waiting);
		waiting = undefined;
	};
	const follow = () => {
		const now = shares.find(session);
		if (now !== tab) {
			unwatch();
			waiting = undefined;
			tab = now;
			unwatch =
				now?.watch({
					state: sendState,
					frame: (picture, width, height) => {
						const head = Buffer.alloc(4);
						head.writeUInt16BE(width, 0);
						head.writeUInt16BE(height, 2);
						waiting = Buffer.concat([head, picture]);
						flush();
					},
				}) ?? (() => {});
		}
		sendState();
	};
	const end = shares.watch(session, follow);
	const check = setInterval(() => {
		allowed().catch(() => socket.close(CLOSE_FORBIDDEN, "forbidden"));
	}, CHECK_MS);
	socket.on("message", (data: unknown, binary: boolean) => {
		if (binary || socket.readyState !== socket.OPEN) return;
		let input: unknown;
		try {
			input = JSON.parse(String(data));
		} catch {
			return;
		}
		if (checkValue(PaneInput, input) !== undefined) return;
		const checked = input as PaneInput;
		if (checked.type === "ack") {
			flying = Math.max(0, flying - 1);
			flush();
		} else tab?.input(checked);
	});
	socket.once("close", () => {
		clearInterval(check);
		end();
		unwatch();
	});
	follow();
}
