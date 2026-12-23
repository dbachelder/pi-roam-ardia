import { type Context, defineFacet, idOf, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import {
	CheckRow,
	ErrorLine,
	PublicIcon,
	useAction,
	useHeld,
	useThing,
	useThings,
} from "@earendil-works/pi-roam/v1/web";
import { useMachines } from "@earendil-works/pi-roam/v1/web/environments";
import { type SwitchLabel, switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { SessionParts, type SidePartProps, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useMemo, useRef } from "react";
import { Ardia, ArdiaToolsKind, TOOL_NAMES, type ToolName } from "./contract.ts";
import { messages } from "./messages.ts";
import { ArdiaPane, type Calls, type MachineChoice } from "./pane.tsx";
import { ardiaWeb } from "./web-plugin.ts";

const token = ardiaWeb.sidePart<undefined>("pane");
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
const LOCATION = ["location"] as const;

function ArdiaSide({ session }: SidePartProps<undefined>) {
	return <Connected key={session} session={session} />;
}

/** The machines the person may use here, the one the session works on first; `undefined` while they load. */
function usePlaces(session: SessionId): readonly MachineChoice[] | undefined {
	const machines = useMachines(session);
	const agents = useThings(session, { kind: AgentKind });
	const nearest = agents.kind === "ready" ? agents.rows.at(-1) : undefined;
	const own = nearest?.from === null ? idOf(AgentKind, nearest) : undefined;
	const agent = useThing(AgentKind, session, own, LOCATION);
	const current = agent.kind === "ready" ? agent.held.data.location?.machine : undefined;
	const waiting = machines.kind === "loading" || agents.kind === "loading" || (own && agent.kind === "loading");
	const rows = machines.kind === "ready" ? machines.rows : undefined;
	return useMemo(() => {
		if (waiting) return undefined;
		return (rows ?? [])
			.filter(({ access }) => access === "use")
			.sort((a, b) => Number(b.machine === current) - Number(a.machine === current))
			.map(({ machine, name, status }) => ({ at: machine, name, offline: status === "unavailable" }));
	}, [waiting, rows, current]);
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
			tabs: async (at) => (await run((ctx) => remote.tabs({ at }, ctx))).profiles,
			icons: async (at) => (await run((ctx) => remote.icons({ at }, ctx))).icons,
			bind: async (at, open) => void (await run((ctx) => remote.bind({ at, open }, ctx))),
			press: async (button, at) => void (await run((ctx) => remote.press({ button, at }, ctx))),
			navigate: async (url) => void (await run((ctx) => remote.navigate({ url }, ctx))),
		};
	}, [remote]);
	const machines = usePlaces(session);
	if (calls && machines) return <ArdiaPane calls={calls} machines={machines} />;
	if (hold.kind === "loading" || hold.kind === "ready") return null;
	return <ErrorLine text={hold.kind === "failed" ? hold.error : hold.why} />;
}
