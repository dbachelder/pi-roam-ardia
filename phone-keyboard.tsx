import { KeyboardIcon } from "@earendil-works/pi-roam/v1/web";
import { type RefObject, useRef } from "react";
import type { PaneInput } from "./contract.ts";
import { keyInput, typed } from "./keys.ts";
import styles from "./pane.module.css";

/** Something to delete: without it a phone doesn't tell of Backspace. */
const EMPTY = " ";

type FieldProps = { field: RefObject<HTMLTextAreaElement | null>; send: (input: PaneInput) => void };

/**
 * An unseen text field: a phone shows its keyboard only for one. What is typed there, corrected or picked from its
 * suggestions goes to the web page's focus.
 */
export function PhoneField({ field, send }: FieldProps) {
	const held = useRef(EMPTY);
	const reset = (element: HTMLTextAreaElement) => {
		held.current = EMPTY;
		element.value = EMPTY;
	};
	return (
		<textarea
			ref={field}
			className={styles.phoneField}
			aria-label="Type into the page"
			tabIndex={-1}
			autoCapitalize="off"
			autoComplete="off"
			autoCorrect="off"
			spellCheck={false}
			defaultValue={EMPTY}
			onFocus={(event) => {
				reset(event.currentTarget);
				event.currentTarget.setSelectionRange(EMPTY.length, EMPTY.length);
			}}
			onBlur={(event) => reset(event.currentTarget)}
			onInput={(event) => {
				const { value } = event.currentTarget;
				for (const input of typed(held.current, value)) send(input);
				held.current = value;
				if (value === "" || value.endsWith("\n")) reset(event.currentTarget);
			}}
			onKeyDown={(event) => {
				// Text comes as input, however the keyboard made it; arrows, Tab, Escape and chords don't.
				const chord = event.ctrlKey || event.metaKey;
				if (!chord && ([...event.key].length === 1 || ["Backspace", "Enter"].includes(event.key))) return;
				const input = keyInput(event, "keyDown");
				if (input === undefined) return;
				event.preventDefault();
				event.stopPropagation();
				if (input === "swallow") return;
				send(input);
				if (input.type === "input_keyboard") send({ ...input, eventType: "keyUp" });
			}}
		/>
	);
}

/** Shows and hides the phone's keyboard; there only where there is a touch screen. */
export function KeyboardButton({ field }: Pick<FieldProps, "field">) {
	return (
		<button
			type="button"
			className={styles.keyboard}
			title="Keyboard"
			aria-label="Keyboard"
			// Taking the focus would close the keyboard before the click could.
			onMouseDown={(event) => event.preventDefault()}
			onClick={() => {
				if (document.activeElement === field.current) field.current?.blur();
				else field.current?.focus({ preventScroll: true });
			}}
		>
			<KeyboardIcon size={18} />
		</button>
	);
}
