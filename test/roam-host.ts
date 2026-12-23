// A machine as Pi Roam's connection gives it, here: its real daemon, so programs run as they do on a remote machine.
import { homedir } from "node:os";
import type { FolderPath } from "@earendil-works/pi-roam/v1";
import { Connection, connectionFetch, piEnvDaemons, RemoteExecutionEnv } from "@earendil-works/pi-roam/v1/server";
import { keptTerminals, type MachineHost } from "@earendil-works/pi-roam/v1/server/environments";

export function roamHost(): { host: MachineHost; close: () => void } {
	const connection = new Connection({ command: [piEnvDaemons().local!] });
	const host: MachineHost = {
		env: new RemoteExecutionEnv({ connection, id: "test", cwd: "/" }),
		home: homedir() as FolderPath,
		hidden: [],
		platform: "posix",
		uploads: "/tmp",
		fetch: connectionFetch(connection).fetch,
		terminals: keptTerminals(connection),
	};
	return { host, close: () => connection.close() };
}
