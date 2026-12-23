import { type Context, defineFacet, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import { CheckRow, ErrorLine, PublicIcon, plugin, useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { type SwitchLabel, switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { SessionParts, type SidePartProps, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useMemo, useRef } from "react";
import { Ardia, ArdiaToolsKind, TOOL_NAMES, type ToolName } from "./contract.ts";
import { messages } from "./messages.ts";
import { ArdiaPane, type Calls } from "./pane.tsx";
import { ardiaPlugin } from "./plugin.ts";

const token = plugin(ardiaPlugin.name).sidePart<undefined>("pane");
const labels = Object.fromEntries(
	TOOL_NAMES.map((name) => [name, { label: messages.message("tool", name[0]!.toUpperCase() + name.slice(1)) }]),
) as Record<ToolName, SwitchLabel>;

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	self.contribute(SessionParts, [
		sidePart({ token, title: messages.message("title"), icon: PublicIcon, component: ArdiaSide }),
	]);
	switchesPage(self, ArdiaToolsKind, {
		makeRow: CheckRow,
		icon: PublicIcon,
		switches: TOOL_NAMES,
		labels,
		title: messages.message("tools"),
		note: messages.message("note"),
		hiddenLine: messages.message("hidden"),
	});
});

const none = [] as const;

function ArdiaSide({ session }: SidePartProps<undefined>) {
	return <Connected key={session} session={session} />;
}

function Connected({ session }: { session: SessionId }) {
	const hold = useHeld(Ardia, { session }, none);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const { overlap } = useAction(held);
	const act = useRef(overlap);
	act.current = overlap;
	const remote = held?.plain;
	const calls = useMemo((): Calls | undefined => {
		if (!remote) return undefined;
		async function run<T>(work: (ctx: Context) => Promise<T>): Promise<T> {
			const result = await act.current(work);
			if (result.kind === "failed") throw new Error(result.error);
			return result.value;
		}
		return {
			attach: async () => (await run((ctx) => remote.attach({}, ctx))).url,
			tabs: async (host) => (await run((ctx) => remote.tabs({ host }, ctx))).profiles,
			icons: async (host) => (await run((ctx) => remote.icons({ host }, ctx))).icons,
			bind: async (host, open) => void (await run((ctx) => remote.bind({ host, open }, ctx))),
			press: async (button, host) => void (await run((ctx) => remote.press({ button, host }, ctx))),
			navigate: async (url) => void (await run((ctx) => remote.navigate({ url }, ctx))),
		};
	}, [remote]);
	if (calls) return <ArdiaPane calls={calls} />;
	if (hold.kind === "loading" || hold.kind === "ready") return null;
	return <ErrorLine text={hold.kind === "failed" ? hold.error : hold.why} />;
}
