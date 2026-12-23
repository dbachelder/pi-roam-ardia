import assert from "node:assert/strict";
import { once } from "node:events";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { checkValue } from "@earendil-works/pi-roam/v1";
import { PaneInput, Place } from "../contract.ts";
import { here, throughRoam, unreached } from "../link.ts";
import { Machine } from "../machine.ts";
import { argvOf } from "../shared-tab.ts";
import { roamHost } from "./roam-host.ts";

it("never lets a host name be an option of ssh, or an agent's text one of ardia", () => {
	for (const host of ["ssh:m5", "ssh:dan@mac.example-net.ts.net", "fd1dfd0a-6d9a"])
		assert.equal(checkValue(Place, host), undefined, host);
	for (const host of ["", "ssh:", "ssh:-oProxyCommand=x", "ssh:a b", "ssh:a;b", "ssh:$(x)"])
		assert.notEqual(checkValue(Place, host), undefined, host);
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
	const roam = roamHost();
	t.after(roam.close);
	for (const link of [here, throughRoam(roam.host)]) {
		const machine = new Machine("test", link, cli);
		const session = await machine.session("test");
		const stop = new AbortController();
		const slow = session.run(["slow"], stop.signal);
		assert.deepEqual(await session.run(["get", "url"]), { argv: ["get", "url"] });
		stop.abort(new Error("paused"));
		await assert.rejects(slow, /paused/);
		// Longer than a terminal's line, and with its control characters: it must pass as it is.
		const text = `\u0003\u0004\u001a\r\n\u007f${"é".repeat(100_000)}`;
		assert.deepEqual(await session.run(["fill", text]), { argv: ["fill", text] });
		await assert.rejects(session.run(["die"]), /Ardia isn't running/);
		assert.equal(session.ended, true);
		assert.equal(
			await machine.shell('printf "%s|" "$@"; cat', ["a b", "$(x)'"], 5000, "in\0put"),
			"a b|$(x)'|in\0put",
		);
		await assert.rejects(machine.shell("echo no >&2; exit 3"), /^Error: no$/);
		await assert.rejects(machine.shell("sleep 5", [], 100), /in time/);
	}
});

it("carries a port of one of Pi Roam's machines, both ways and byte for byte", async (t) => {
	const roam = roamHost();
	t.after(roam.close);
	const echo = createServer((socket) => socket.pipe(socket)).listen(0, "127.0.0.1");
	await once(echo, "listening");
	t.after(() => echo.close());
	const { port } = echo.address() as { port: number };
	// The same number on the other loopback address stands in for the other machine's.
	const end = await throughRoam(roam.host).forward(port, "127.0.0.2");
	t.after(end);
	const socket = connect(port, "127.0.0.2");
	const sent = Buffer.from(Array.from({ length: 300_000 }, (_, index) => (index * 7) % 256));
	const got: Buffer[] = [];
	socket.on("data", (bytes) => got.push(bytes));
	for (let at = 0; at < sent.length; at += 5000) socket.write(sent.subarray(at, at + 5000));
	while (Buffer.concat(got).length < sent.length) await once(socket, "data");
	assert.ok(Buffer.concat(got).equals(sent));
	const closed = once(socket, "close");
	end();
	await closed;
});

it("asks again when Ardia had no connection free, and never after any other failure", async (t) => {
	const folder = mkdtempSync(join(tmpdir(), "ardia-full-"));
	t.after(() => rmSync(folder, { recursive: true, force: true }));
	const cli = join(folder, "ardia");
	const asked = join(folder, "asked");
	// Stands in for `ardia call`: turned away twice, in Ardia's words on macOS and on Linux, then as the method says.
	writeFileSync(
		cli,
		`#!/bin/sh
echo "$2" >> "${asked}"
case $(wc -l < "${asked}" | tr -d ' ') in
1) echo "ardia: Ardia didn't let this program control it (Too many programs are connected to Ardia)" >&2; exit 2;;
2) echo "ardia: Ardia isn't running. (/x/ArdiaControl.sock: Connection reset by peer)" >&2; exit 2;;
esac
[ "$2" = works ] && echo '{"ok":true}' && exit
echo "ardia: Ardia closed the connection" >&2; exit 2
`,
	);
	chmodSync(cli, 0o755);
	const machine = new Machine("here", here, cli);
	assert.deepEqual(await machine.call("works", {}), { ok: true });
	await assert.rejects(machine.call("drops", {}), /closed the connection/);
	assert.equal(readFileSync(asked, "utf8"), "works\nworks\nworks\ndrops\n");
});

it("says in plain words that a machine is offline", () => {
	assert.equal(
		unreached({ message: "radius: refused (machineOffline)" }).message,
		"That machine is offline. It may be off or asleep.",
	);
	assert.match(unreached({ message: "x" }).message, /can't be reached now\. x$/);
});
