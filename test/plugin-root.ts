import { copyFile, mkdtemp, readdir, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** A copy of the plugin outside this repository: Pi forbids nested plugins, and node_modules holds the built-in ones. */
export async function pluginRoot(): Promise<{ root: string; remove: () => Promise<void> }> {
	const source = fileURLToPath(new URL("../", import.meta.url));
	const root = await realpath(await mkdtemp(join(tmpdir(), "pi-roam-ardia-test-")));
	for (const name of await readdir(source))
		if (/\.(tsx?|css)$/.test(name) || name === "plugin.json" || name === "package.json")
			await copyFile(join(source, name), join(root, name));
	await symlink(join(source, "node_modules"), join(root, "node_modules"));
	return { root, remove: () => rm(root, { recursive: true, force: true }) };
}
