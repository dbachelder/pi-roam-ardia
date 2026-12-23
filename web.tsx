import { type Context, defineFacet, idOf, type SessionId, Translations, uuidv7 } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation, AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import {
	CheckRow,
	ErrorLine,
	PublicIcon,
	useAction,
	useHeld,
	useRegistry,
	useThing,
	useThings,
} from "@earendil-works/pi-roam/v1/web";
import { useMachines } from "@earendil-works/pi-roam/v1/web/environments";
import { type SwitchLabel, switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import {
	type AttachReport,
	ComposerParts,
	SessionParts,
	type SidePartProps,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useMemo, useRef, useState } from "react";
import { commentParts } from "./comment.ts";
import { Ardia, ArdiaToolsKind, TOOL_NAMES, type ToolName } from "./contract.ts";
import { messages } from "./messages.ts";
import { ArdiaPane, type Calls, type Comment, type MachineChoice } from "./pane.tsx";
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

function ArdiaSide({ session, conversation }: SidePartProps<undefined>) {
	return <Connected key={`${session} ${conversation}`} session={session} conversation={conversation} />;
}

/** Sends a comment to the session's agent, its picture attached as the composer attaches files. */
function useComment(session: SessionId, conversation: ConversationKey) {
	const feed = useHeld(AgentConversation, { session, conversation }, none);
	const sender = feed.kind === "ready" ? feed.held : undefined;
	const { overlap } = useAction(sender);
	const files = useRegistry(ComposerParts)?.get("pi.files.attach")?.value;
	const Attacher = files?.slot === "attach" ? files.component : undefined;
	const [upload, setUpload] = useState<AttachReport>({ kind: "loading" });
	const where = useMemo(() => ({ workspace: session, session, conversation }), [session, conversation]);
	const comment: Comment = async (picked, text, viewport) => {
		const channel = sender?.can.send;
		if (!channel) throw new Error("You cannot send to this conversation.");
		if (!Attacher || upload.kind !== "attach")
			throw new Error(upload.kind === "none" ? upload.why : "Files cannot be attached here.");
		const parts = await commentParts(picked, text, viewport, upload.attach);
		const sent = await overlap((ctx) => channel.submit({ parts, whenBusy: "steer", requestId: uuidv7() }, ctx));
		if (sent.kind === "failed") throw new Error(sent.error);
	};
	return { comment, attacher: Attacher && <Attacher where={where} report={setUpload} /> };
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

function Connected({ session, conversation }: { session: SessionId; conversation: ConversationKey }) {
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
			pick: (x, y) => run((ctx) => remote.pick({ x, y }, ctx)),
		};
	}, [remote]);
	const machines = usePlaces(session);
	const { comment, attacher } = useComment(session, conversation);
	if (calls && machines)
		return (
			<>
				{attacher}
				<ArdiaPane calls={calls} comment={comment} machines={machines} />
			</>
		);
	if (hold.kind === "loading" || hold.kind === "ready") return null;
	return <ErrorLine text={hold.kind === "failed" ? hold.error : hold.why} />;
}
