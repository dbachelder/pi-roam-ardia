import { join } from "node:path";
import {
	allow,
	type Ctx,
	checkValue,
	contribute,
	defineFacet,
	deny,
	forbidden,
	invalid,
	isChordError,
	obj,
	type PiRoamPrincipal,
	SessionId,
} from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { callerOfPrincipal, givesTo, Http, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { checkAccess } from "./access.ts";
import { Ardia, ArdiaToolsKind, TOOL_NAMES, TOOLS, type ToolName } from "./contract.ts";
import { CLOSE_FORBIDDEN, serveLive } from "./live-socket.ts";
import { ArdiaError } from "./machine.ts";
import { messages } from "./messages.ts";
import { ardiaPlugin } from "./plugin.ts";
import { Shares } from "./shares.ts";

const switches = ardiaPlugin.thingValue(ArdiaToolsKind, "switches", switchesValue(TOOL_NAMES));
const present = allow({});
const absent = deny("ardia: access denied", messages.message("denied"));
const LIVE_PATH = ardiaPlugin.route("live");
const DONE = "done" as const;

/** `work`'s answer; what Ardia or ssh said when it fails, in words for the person or the agent. */
async function said<T>(work: () => Promise<T>): Promise<T> {
	try {
		return await work();
	} catch (error) {
		if (isChordError(error) || !(error instanceof ArdiaError)) throw error;
		throw invalid("args", error.message, { message: messages.message("problem", error.message) });
	}
}

export default defineFacet((host) => {
	serveToolSwitches(host, ArdiaToolsKind, TOOL_NAMES, switches);
	let shares: Shares | undefined;
	const ready = (): Shares => {
		if (!shares) throw new ArdiaError("The Ardia plugin is still starting.");
		return shares;
	};
	contribute(host, ardiaPlugin.id("shares"), (self) => {
		const runtime = self.registry(ServerRuntime);
		self.open(
			async () => {
				// PI_ROAM_ARDIA_CLI: another `ardia` command, for a second Ardia or a test's.
				shares = new Shares(join(runtime.value.dataDir, ardiaPlugin.name), process.env.PI_ROAM_ARDIA_CLI);
				return shares;
			},
			(opened) => opened.close(),
		);
	});
	contribute(host, ardiaPlugin.id("live"), (self) => {
		const things = self.get(Things, {});
		self.contribute(Http, {
			sockets: {
				[`${LIVE_PATH}/:session`]: async (socket, request, ctx) => {
					const session = request.params.session;
					if (session === undefined || checkValue(SessionId, session) !== undefined || !shares) {
						socket.close(CLOSE_FORBIDDEN, "forbidden");
						return;
					}
					const allowed = () => checkAccess(things, session as SessionId, "owner", ctx as Ctx<PiRoamPrincipal>);
					try {
						await allowed();
					} catch {
						socket.close(CLOSE_FORBIDDEN, "forbidden");
						return;
					}
					if (socket.readyState === socket.OPEN) serveLive(socket, session as SessionId, shares, allowed);
				},
			},
		});
	});
	host.serve(
		Ardia,
		({ session }, _principal, _admitted, self) => {
			const things = self.get(Things, {});
			const signIns = self.get(SignIns, {});
			return {
				tabs: async ({ host: at }, ctx) => {
					await checkAccess(things, session, "owner", ctx);
					return said(async () => ({ profiles: await ready().machine(at).profiles() }));
				},
				icons: async ({ host: at }, ctx) => {
					await checkAccess(things, session, "owner", ctx);
					return said(async () => ({ icons: await ready().machine(at).icons() }));
				},
				bind: async ({ host: at, open }, ctx) => {
					await checkAccess(things, session, "owner", ctx);
					await said(() => ready().bind(session, at, open));
					return DONE;
				},
				press: async ({ button, host: at }, ctx) => {
					await checkAccess(things, session, "owner", ctx);
					await said(async () => {
						if (button === "unbind") return ready().unbind(session);
						if (button === "forgetHost") return ready().forgetHost(session, at ?? "");
						const tab = ready().get(session);
						if (button === "take") tab.take();
						else if (button === "handBack") tab.handBack();
						else if (button === "show") await tab.show();
						else {
							tab.take();
							await tab.move(button);
						}
					});
					return DONE;
				},
				navigate: async ({ url }, ctx) => {
					await checkAccess(things, session, "owner", ctx);
					await said(async () => {
						const tab = ready().get(session);
						tab.take();
						await tab.navigate(url);
					});
					return DONE;
				},
				attach: async (_args, ctx) => {
					await checkAccess(things, session, "owner", ctx);
					const { principal } = ctx;
					if (principal?.kind !== "person" || principal.signIn === undefined)
						throw forbidden("ardia: no sign-in", { message: messages.message("denied") });
					return signIns.urlToken(
						{ signIn: principal.signIn, path: `${LIVE_PATH}/${encodeURIComponent(session)}` },
						ctx,
					);
				},
				agent: async ({ tool, args }, ctx) => {
					await checkAccess(things, session, "agent", ctx);
					const parsed = JSON.parse(args) as Record<string, unknown>;
					// The worker checked them against the same schema; the server doesn't take its word.
					if (checkValue(obj(TOOLS[tool as ToolName]), parsed) !== undefined)
						throw invalid("args", "ardia: the tool's parameters are wrong");
					return said(async () =>
						JSON.stringify(
							(await ready()
								.get(session)
								.agent(tool as ToolName, parsed)) ?? null,
						),
					);
				},
			};
		},
		{
			admit: ({ session }, principal, self) => {
				const answers = givesTo(self, session, callerOfPrincipal(principal));
				return self.derive([answers], ([given]) => (Object.hasOwn(given, session) ? present : absent));
			},
		},
	);
});
