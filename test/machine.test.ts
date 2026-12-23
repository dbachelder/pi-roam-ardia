import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { checkValue } from "@earendil-works/pi-roam/v1";
import { Host, PaneInput } from "../contract.ts";
import { Machine } from "../machine.ts";
import { argvOf } from "../shared-tab.ts";

it("never lets a host name be an option of ssh, or an agent's text one of ardia", () => {
	for (const host of ["", "m5", "dan@mac.example-net.ts.net"]) assert.equal(checkValue(Host, host), undefined, host);
	for (const host of ["-oProxyCommand=x", "a b", "a;b", "$(x)"])
		assert.notEqual(checkValue(Host, host), undefined, host);
	assert.deepEqual(argvOf("fill", { target: "@e1", text: "--force" }), ["fill", "@e1", "--", "--force"]);
	assert.notEqual(checkValue(PaneInput, { type: "chord", key: "--help" }), undefined);
});

it("cancels one command and keeps the session, and says what an ended one said", async (t) => {
	const folder = mkdtempSync(join(tmpdir(), "ardia-machine-"));
	t.after(() => rmSync(folder, { recursive: true, force: true }));
	const cli = join(folder, "ardia");
	// Stands in for `ardia browse stdio`: "slow" answers only when cancelled, "die" ends the command.
	writeFileSync(
		cli,
		`#!${process.execPath}
const say = (id, body) => console.log(JSON.stringify({ id, ok: body.success, out: JSON.stringify(body), error: "", code: 0 }));
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
	const { id, argv, cancel } = JSON.parse(line);
	if (cancel !== undefined) say(cancel, { success: false, error: "cancelled" });
	else if (argv[0] === "die") { console.error("Ardia isn't running"); process.exit(1); }
	else if (argv[0] !== "slow") say(id, { success: true, data: { argv } });
});
`,
	);
	chmodSync(cli, 0o755);
	const session = new Machine("", cli).session("test");
	const stop = new AbortController();
	const slow = session.run(["slow"], stop.signal);
	assert.deepEqual(await session.run(["get", "url"]), { argv: ["get", "url"] });
	stop.abort(new Error("paused"));
	await assert.rejects(slow, /paused/);
	assert.deepEqual(await session.run(["read"]), { argv: ["read"] });
	await assert.rejects(session.run(["die"]), /Ardia isn't running/);
	assert.equal(session.ended, true);
});
