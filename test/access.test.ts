import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, type PiRoamPrincipal, sessionOf } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, person, testServer } from "@earendil-works/pi-roam/v1/testing";
import { checkAccess } from "../access.ts";

it("lets in the owner and the session's own agents, and nobody once someone else is in the session", async (t) => {
	const server = await testServer({}, context);
	t.after(() => server.close(context));
	const user = await owner(server, context);
	const things = await server.host.get(Things, {}, context);
	t.after(() => things.release());
	const by = { kind: "person", person: user.person } as const;
	const workspace = await things.pi({}, context);
	const make = async () =>
		sessionOf(
			(
				await makeWorkspace(
					things,
					SessionWorkspace,
					{ workspace, name: "Test", input: { shared: false }, by },
					context,
				)
			).workspace,
		);
	const session = await make();
	const other = await make();
	const agent = { kind: "worker", session } as const;
	const check = (principal: PiRoamPrincipal, as: "owner" | "agent") =>
		server.host.root((ctx) => checkAccess(things, session, as, ctx), context, { principal });
	const denied = /not the owner's alone/;

	await check(user, "owner");
	await check(agent, "agent");
	// The agent can't press the pane's buttons, a person can't call as the agent, another session's agent can't at all.
	await assert.rejects(check(agent, "owner"), denied);
	await assert.rejects(check(user, "agent"), denied);
	await assert.rejects(check({ kind: "worker", session: other }, "agent"), denied);
	await assert.rejects(check({ kind: "server" }, "owner"), denied);

	const guest = await person(server, { name: "Guest", in: [session] }, context);
	await assert.rejects(check(guest, "owner"), denied);
	await assert.rejects(check(user, "owner"), denied);
	await assert.rejects(check(agent, "agent"), denied);
});
