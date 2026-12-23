// Who may use a session's Ardia tab. The tab is signed in as the owner, so: the Pi's owner and the session's own agents,
// and only while nobody else is let into the session. Adapted from pi-roam-browser (see
// NOTICE-pi-roam-browser).

import {
	type Ctx,
	forbidden,
	NO_THING,
	type PersonId,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
	ShareList,
	type ThingId,
	until,
} from "@earendil-works/pi-roam/v1";
import { callerKey, SessionAccess, type Things } from "@earendil-works/pi-roam/v1/server";
import { messages } from "./messages.ts";

function denied() {
	return forbidden("ardia: the session is not the owner's alone", { message: messages.message("denied") });
}

// A private session still takes direct grants and admins; the share list has both.
async function checkShares(session: SessionId, thing: ThingId, owner: PersonId, ctx: Ctx<PiRoamPrincipal>) {
	const share = await ctx.get(ShareList, { workspace: session, thing });
	const { rows } = await until(share.list, (value) => value !== undefined, ctx);
	if (!rows.some((row) => row.owner && row.party.kind === "person" && row.party.person === owner)) throw denied();
	for (const { party } of rows) {
		if (party.kind === "person" && party.person === owner) continue;
		if (party.kind === "agent" && party.session === session) continue;
		throw denied();
	}
}

/** Refuses the caller unless it is `as` (the owner, or an agent of `session`) and the session is the owner's alone. */
export async function checkAccess(
	things: Reference<typeof Things>,
	session: SessionId,
	as: "owner" | "agent",
	ctx: Ctx<PiRoamPrincipal>,
): Promise<void> {
	const { principal } = ctx;
	const owner = await things.owner({}, ctx);
	if (as === "owner" ? principal?.kind !== "person" : principal?.kind !== "worker") throw denied();
	if (principal?.kind === "person" && principal.person !== owner) throw denied();
	if (principal?.kind === "worker" && principal.session !== session) throw denied();
	const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(principal!) });
	const answer = await until(access.answer, (value) => value !== undefined, ctx);
	if (!answer?.ticks.includes("read")) throw denied();
	await checkShares(session, NO_THING, owner, ctx);
	await checkShares(session, answer.agentThing, owner, ctx);
	ctx.abortSignal?.throwIfAborted();
}
