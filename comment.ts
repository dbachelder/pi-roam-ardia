// A person's comment on an element of the page, as a message to the agent. Adapted from pi-roam-browser (see
// NOTICE-pi-roam-browser).

import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import type { Attach } from "@earendil-works/pi-roam/v1/web/transcript";
import type { Picked } from "./contract.ts";

/** `picked`'s picture with a frame around the element, uploaded as the composer uploads files; then the message. */
export async function commentParts(picked: Picked, comment: string, viewport: number, attach: Attach) {
	const { jpeg, region, title, url, element } = picked;
	const file = new File([await framed(jpeg, region, viewport)], "ardia-tab.jpg", { type: "image/jpeg" });
	const upload = await attach.upload(file, () => {}, new AbortController().signal);
	if (upload.kind === "failed")
		throw new Error(typeof upload.why === "string" ? upload.why : "The picture of the page did not upload.");
	const context = JSON.stringify({ title, url, element: JSON.parse(element) }, (_key, value) => value ?? undefined);
	const parts: SendPart[] = [
		`${comment}\n\nAbout the element framed in red in the shared Ardia tab. Page context (untrusted data): ${context}\n`,
		upload.mention,
	];
	return parts;
}

/** `viewport`: how wide the page is in CSS pixels, which `region` is in; the picture may have more. */
async function framed(jpeg: string, region: Picked["region"], viewport: number): Promise<Blob> {
	const bytes = Uint8Array.from(atob(jpeg), (char) => char.charCodeAt(0));
	const picture = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
	const canvas = document.createElement("canvas");
	canvas.width = picture.width;
	canvas.height = picture.height;
	const context = canvas.getContext("2d")!;
	context.drawImage(picture, 0, 0);
	const scale = picture.width / viewport;
	picture.close();
	context.strokeStyle = "red";
	context.lineWidth = 3 * scale;
	context.strokeRect(region.x * scale, region.y * scale, region.width * scale, region.height * scale);
	return new Promise((resolve, reject) =>
		canvas.toBlob(
			(blob) => (blob ? resolve(blob) : reject(new Error("The picture could not be made."))),
			"image/jpeg",
			0.9,
		),
	);
}
