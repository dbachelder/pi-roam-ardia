import {
	arr,
	bool,
	int,
	lit,
	method,
	num,
	obj,
	oneOf,
	opt,
	Server,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { ardiaPlugin } from "./plugin.ts";

/** The machine Ardia runs on: "" is Pi's own, else a destination of its `ssh` (an alias, or user@host). */
export const Host = str({ max: 255, pattern: "^([A-Za-z0-9_][A-Za-z0-9_.@-]*)?$" });

/** Never a flag: a value starting with a dash could turn into an option of the `ardia` command. */
const target = str({ min: 1, max: 4096, pattern: "^[^-]" });
const url = str({ min: 1, max: 65536, pattern: "^https?://" });
const key = str({ min: 1, max: 64, pattern: "^[^-]|^-$" });

export const TabRow = obj({ id: str(), title: str(), url: str() });
export type TabRow = Static<typeof TabRow>;

/** One Ardia profile and its open web pages, the last used first; `color` is one of Ardia's names or #rrggbb. */
export const ProfileTabs = obj({ id: str(), name: str(), color: str(), isDefault: bool(), tabs: arr(TabRow) });
export type ProfileTabs = Static<typeof ProfileTabs>;

/** A page icon as a data: address, and the tabs that show it. */
export const TabIcon = obj({ icon: str(), tabs: arr(str()) });
export type TabIcon = Static<typeof TabIcon>;

/** What the agent may do in the bound tab, each with its parameters. */
export const TOOLS = {
	status: {},
	snapshot: { all: opt(bool()) },
	read: {},
	screenshot: {},
	click: { target },
	hover: { target },
	fill: { target, text: str({ max: 100_000 }) },
	select: { target, value: target },
	press: { key },
	scroll: { direction: oneOf("up", "down", "left", "right"), pixels: opt(int({ min: 1, max: 20_000 })) },
	wait: { text: opt(target), milliseconds: opt(int({ min: 1, max: 30_000 })) },
	navigate: { url },
	back: {},
	forward: {},
	reload: {},
} as const;
export type ToolName = keyof typeof TOOLS;
export const TOOL_NAMES = Object.keys(TOOLS) as [ToolName, ...ToolName[]];

export const ArdiaToolsKind = ardiaPlugin.thing("tools", toolSwitches(TOOL_NAMES, "Ardia tools"));

const Done = lit("done");
const none = obj({});

export const Ardia = ardiaPlugin.remote("ardia", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		/** The owner's: Ardia's profiles on `host`, with their open tabs. */
		tabs: method(obj({ host: Host }), obj({ profiles: arr(ProfileTabs) })),
		/** The owner's: those tabs' icons, as far as Ardia has them; apart, as reading them takes longer. */
		icons: method(obj({ host: Host }), obj({ icons: arr(TabIcon) })),
		/** The owner's: shares an open tab, or a new one at `url` in `profile`, with this session. */
		bind: method(
			obj({
				host: Host,
				open: union([
					obj({ tab: str({ min: 1, max: 128 }) }),
					obj({ url, profile: opt(str({ min: 1, max: 128 })) }),
				]),
			}),
			Done,
		),
		/** The owner's: a button of the pane. Unbind leaves the tab open in Ardia. */
		press: method(
			obj({
				button: oneOf("unbind", "take", "handBack", "back", "forward", "reload", "show", "forgetHost"),
				host: opt(Host),
			}),
			Done,
		),
		navigate: method(obj({ url }), Done),
		/** The owner's: a single-use address of the live view's socket. */
		attach: method(none, obj({ url: str() })),
		/** The agent's: one tool call in the bound tab; answers JSON. */
		agent: method(obj({ tool: oneOf(...TOOL_NAMES), args: str({ max: 200_000 }) }), str()),
	},
});

/** What the pane shows, pushed over the socket at each change. */
export type PaneState = {
	readonly hosts: readonly string[];
	readonly tab?: {
		readonly host: string;
		readonly title: string;
		readonly url: string;
		readonly control: "shared" | "you";
		readonly agentBusy: boolean;
		readonly view: "starting" | "live" | "hidden" | "closed" | "lost";
		readonly problem?: string;
	};
};

/** What the page sends over the socket: input in CSS pixels of the web page, and an ack per frame drawn. */
export const PaneInput = union([
	obj({ type: lit("ack") }),
	/** Pasted text, or a key chord, at the page's focus. */
	obj({ type: lit("paste"), text: str({ max: 1_000_000 }) }),
	obj({ type: lit("chord"), key }),
	obj({
		type: lit("input_mouse"),
		eventType: oneOf("mousePressed", "mouseReleased", "mouseMoved", "mouseWheel"),
		x: num(),
		y: num(),
		button: oneOf("none", "left", "middle", "right"),
		clickCount: opt(int()),
		deltaX: opt(num()),
		deltaY: opt(num()),
		modifiers: int(),
	}),
	obj({
		type: lit("input_keyboard"),
		eventType: oneOf("keyDown", "keyUp"),
		key: str({ max: 32 }),
		code: str({ max: 32 }),
		text: opt(str({ max: 8 })),
		windowsVirtualKeyCode: int(),
		modifiers: int(),
	}),
]);
export type PaneInput = Static<typeof PaneInput>;
