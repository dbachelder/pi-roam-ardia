// The mouse pointer a page wants at a point: Ardia's live view is a picture and doesn't tell.

/** Runs in the web page: what its own browser would show at `x`, `y`, through shadow roots and frames of its site. */
function inPage(x: number, y: number): string {
	let root: Document | ShadowRoot = document;
	let element: Element | null = null;
	for (;;) {
		const found: Element | null = root.elementFromPoint(x, y);
		if (!found || found === element) break;
		element = found;
		if (found instanceof HTMLIFrameElement && found.contentDocument) {
			const box = found.getBoundingClientRect();
			x -= box.left + found.clientLeft;
			y -= box.top + found.clientTop;
			root = found.contentDocument;
		} else if (found.shadowRoot) root = found.shadowRoot;
		else break;
	}
	if (!element) return "default";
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
			if (x >= line.left && x <= line.right && y >= line.top && y <= line.bottom) return "text";
	}
	return "default";
}

export function cursorScript(x: number, y: number): string {
	return `(${inPage})(${Number(x)}, ${Number(y)})`;
}

/** What the page answered, if it is a pointer to show. Never none: a page that draws its own does so too late here. */
export function cursorOf(answer: unknown): string {
	return typeof answer === "string" && /^[a-z-]{1,20}$/.test(answer) && answer !== "none" ? answer : "default";
}
