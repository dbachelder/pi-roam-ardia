// What Ardia's live view, a picture, doesn't tell: asked of the web page itself, by scripts that run in it.

import { checkValue, num, obj, type Static, str } from "@earendil-works/pi-roam/v1";

/** The element at a point, through shadow roots and frames of its site; `left` and `top`: where its frame starts. */
function elementAt(x: number, y: number): { element: Element; left: number; top: number } | undefined {
	let root: Document | ShadowRoot = document;
	let element: Element | null = null;
	let left = 0;
	let top = 0;
	for (;;) {
		const found: Element | null = root.elementFromPoint(x - left, y - top);
		if (!found || found === element) break;
		element = found;
		if (found instanceof HTMLIFrameElement && found.contentDocument) {
			const box = found.getBoundingClientRect();
			left += box.left + found.clientLeft;
			top += box.top + found.clientTop;
			root = found.contentDocument;
		} else if (found.shadowRoot) root = found.shadowRoot;
		else break;
	}
	return element ? { element, left, top } : undefined;
}

/** The mouse pointer the page's own browser would show at a point. */
function pointerAt(at: typeof elementAt, x: number, y: number): string {
	const found = at(x, y);
	if (!found) return "default";
	const { element, left, top } = found;
	const { cursor, userSelect } = getComputedStyle(element);
	// After any pictures of the site's own comes the keyword for when they can't be had.
	const keyword = cursor.slice(cursor.lastIndexOf(",") + 1).trim();
	if (keyword !== "auto") return keyword;
	if (userSelect === "none") return "default";
	for (const node of element.childNodes) {
		if (node.nodeType !== 3) continue;
		const range = element.ownerDocument.createRange();
		range.selectNodeContents(node);
		for (const line of range.getClientRects())
			if (x - left >= line.left && x - left <= line.right && y - top >= line.top && y - top <= line.bottom)
				return "text";
	}
	return "default";
}

/** What is at a point, for a person's comment on it. Adapted from pi-roam-browser (see NOTICE-pi-roam-browser). */
function describeAt(at: typeof elementAt, x: number, y: number) {
	const found = at(x, y);
	if (!found) return undefined;
	const { element, left, top } = found;
	const path: string[] = [];
	for (let node: Element | null = element; node; node = node.parentElement) {
		if (node.id) {
			path.unshift(`#${CSS.escape(node.id)}`);
			break;
		}
		const index = node.parentElement ? [...node.parentElement.children].indexOf(node) + 1 : 0;
		path.unshift(node.localName + (index ? `:nth-child(${index})` : ""));
	}
	const style = getComputedStyle(element);
	const styles = ["display", "color", "background-color", "font-family", "font-size", "font-weight", "padding"];
	const details = {
		selector: path.join(" > "),
		tag: element.localName,
		classes: element.getAttribute("class")?.slice(0, 300),
		role: element.getAttribute("role"),
		label: element.getAttribute("aria-label")?.slice(0, 300),
		text: element.textContent?.trim().replaceAll(/\s+/g, " ").slice(0, 300),
		frame: element.ownerDocument === document ? undefined : element.ownerDocument.URL.slice(0, 300),
		styles: Object.fromEntries(styles.map((name) => [name, style.getPropertyValue(name)])),
	};
	const box = element.getBoundingClientRect();
	return {
		element: JSON.stringify(details),
		region: { x: box.x + left, y: box.y + top, width: box.width, height: box.height },
	};
}

// The helper goes in as an argument: a name would not survive a build that renames functions.
export function pointerScript(x: number, y: number): string {
	return `(${pointerAt})(${elementAt}, ${Number(x)}, ${Number(y)})`;
}

export function describeScript(x: number, y: number): string {
	return `(${describeAt})(${elementAt}, ${Number(x)}, ${Number(y)})`;
}

/** What the page answered, if it is a pointer to show. Never none: a page that draws its own does so too late here. */
export function pointerOf(answer: unknown): string {
	return typeof answer === "string" && /^[a-z-]{1,20}$/.test(answer) && answer !== "none" ? answer : "default";
}

/** An element and where it is on the page's picture, in CSS pixels. */
export const Described = obj({
	element: str({ max: 20_000 }),
	region: obj({ x: num(), y: num(), width: num(), height: num() }),
});

/** What the page answered, if it describes an element. */
export function describedOf(answer: unknown): Static<typeof Described> | undefined {
	return checkValue(Described, answer) === undefined ? (answer as Static<typeof Described>) : undefined;
}
