// How large the pane shows the page's picture. The page itself keeps its size: it is laid out for its window in Ardia.

import { lit, num, union } from "@earendil-works/pi-roam/v1";
import { AddIcon } from "@earendil-works/pi-roam/v1/web";
import styles from "./pane.module.css";
import { ardiaWeb } from "./web-plugin.ts";

type Size = { readonly width: number; readonly height: number };

/** "fit": all of it; "fill": no part of the pane empty, the rest a pan away; or a scale. */
export type Zoom = "fit" | "fill" | number;

const MIN = 0.1;
const MAX = 3;
const STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3];

/** Kept on this device. */
export const ZoomSlot = ardiaWeb.pageSlot<Zoom>("zoom", {
	initial: "fill",
	stored: { version: 1, schema: union([lit("fit"), lit("fill"), num({ min: MIN, max: MAX })]) },
});

export function clampZoom(scale: number): number {
	return Math.min(MAX, Math.max(MIN, scale));
}

/** What `zoom` comes to for `page` in `room`. Neither fit nor fill enlarges the page. */
export function scaleOf(zoom: Zoom, page: Size, room: Size): number {
	if (typeof zoom === "number") return zoom;
	if (page.width === 0 || page.height === 0 || room.width === 0 || room.height === 0) return 1;
	const ratios = [room.width / page.width, room.height / page.height];
	return Math.min(1, zoom === "fit" ? Math.min(...ratios) : Math.max(...ratios));
}

export function ZoomControl({ zoom, scale, set }: { zoom: Zoom; scale: number; set: (zoom: Zoom) => void }) {
	// A hair's breadth from a step is on it.
	const smaller = STEPS.findLast((step) => step < scale - 0.01);
	const larger = STEPS.find((step) => step > scale + 0.01);
	const percent = (of: number) => `${Math.round(of * 100)}%`;
	const own = typeof zoom === "number" && !STEPS.includes(zoom);
	return (
		<div className={styles.zoom}>
			<button
				type="button"
				title="Zoom out"
				aria-label="Zoom out"
				disabled={smaller === undefined}
				onClick={() => set(smaller!)}
			>
				−
			</button>
			<select
				aria-label="Zoom"
				value={String(zoom)}
				onChange={({ target: { value } }) => set(value === "fit" || value === "fill" ? value : Number(value))}
			>
				<option value="fill">Fill pane</option>
				<option value="fit">Whole page</option>
				{own && <option value={String(zoom)}>{percent(zoom)}</option>}
				{STEPS.map((step) => (
					<option key={step} value={String(step)}>
						{percent(step)}
					</option>
				))}
			</select>
			<button
				type="button"
				title="Zoom in"
				aria-label="Zoom in"
				disabled={larger === undefined}
				onClick={() => set(larger!)}
			>
				<AddIcon size={16} />
			</button>
		</div>
	);
}
