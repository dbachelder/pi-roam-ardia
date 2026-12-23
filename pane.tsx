import { ChevronLeftIcon, ChevronRightIcon, CloseIcon, PublicIcon, RefreshIcon } from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useState } from "react";
import type { PaneState, ProfileTabs, TabIcon } from "./contract.ts";
import styles from "./pane.module.css";
import { Screen } from "./screen.tsx";
import { useLive } from "./use-live.ts";

type Button = "unbind" | "take" | "handBack" | "back" | "forward" | "reload" | "show" | "forgetHost";

type Open = { tab: string } | { url: string; profile?: string };

/** The server's methods as the pane calls them; each rejects with words for the person. */
export type Calls = {
	attach(): Promise<string>;
	tabs(host: string): Promise<readonly ProfileTabs[]>;
	icons(host: string): Promise<readonly TabIcon[]>;
	bind(host: string, open: Open): Promise<void>;
	press(button: Button, host?: string): Promise<void>;
	navigate(url: string): Promise<void>;
};

/** What was typed as an address: http for this machine's own servers, else https. */
export function addressOf(typed: string): string {
	const text = typed.trim();
	if (/^https?:\/\//i.test(text)) return text;
	return /^(localhost|127\.0\.0\.1|\[::1\])([:/?#]|$)/i.test(text) ? `http://${text}` : `https://${text}`;
}

export function ArdiaPane({ calls }: { calls: Calls }) {
	const live = useLive(calls.attach);
	const [problem, setProblem] = useState("");
	const attempt = (work: Promise<unknown>) => {
		setProblem("");
		work.catch((reason: unknown) => setProblem(reason instanceof Error ? reason.message : String(reason)));
	};
	const { state } = live;
	const shown = problem || live.error || (state?.tab?.view === "live" ? state.tab.problem : undefined);
	return (
		<div className={styles.pane}>
			{shown && (
				<div className={styles.problem} role="alert">
					<span>{shown}</span>
					<button type="button" aria-label="Dismiss" onClick={() => setProblem("")}>
						<CloseIcon size={16} />
					</button>
				</div>
			)}
			{state === undefined ? (
				<div className={styles.empty}>{live.error ? "" : "Connecting…"}</div>
			) : state.tab === undefined ? (
				<Picker calls={calls} hosts={state.hosts} attempt={attempt} />
			) : (
				<Shared key={state.tab.host} calls={calls} tab={state.tab} live={live} attempt={attempt} />
			)}
		</div>
	);
}

type Attempt = (work: Promise<unknown>) => void;

/** Ardia's names for its profile colours; another profile has its own #rrggbb. */
const COLORS: Readonly<Record<string, string>> = {
	plum: "#c07a98",
	blue: "#4691c3",
	purple: "#7873af",
	pink: "#d37b8b",
	red: "#c1575c",
	orange: "#d87249",
	yellow: "#e3ac38",
	green: "#3eb489",
	neutral: "#8e8e93",
};

function Picker({ calls, hosts, attempt }: { calls: Calls; hosts: readonly string[]; attempt: Attempt }) {
	const [host, setHost] = useState(hosts.at(-1) ?? "");
	const [adding, setAdding] = useState(false);
	const [profiles, setProfiles] = useState<readonly ProfileTabs[]>();
	/** By tab id. */
	const [icons, setIcons] = useState<ReadonlyMap<string, string>>(new Map());
	/** The profile a new tab opens in, once one was picked. */
	const [into, setInto] = useState<string>();
	const [failed, setFailed] = useState("");
	/** The tab being shared, or "new". */
	const [sharing, setSharing] = useState<string>();
	const [filter, setFilter] = useState("");
	const load = useCallback(
		(at: string) => {
			setProfiles(undefined);
			setFailed("");
			let current = true;
			calls.tabs(at).then(
				(read) => current && setProfiles(read),
				(reason: unknown) => current && setFailed(reason instanceof Error ? reason.message : String(reason)),
			);
			// Without them the list is as good: a globe stands in.
			calls.icons(at).then(
				(read) =>
					current && setIcons(new Map(read.flatMap(({ icon, tabs }) => tabs.map((tab) => [tab, icon] as const)))),
				() => {},
			);
			return () => {
				current = false;
			};
		},
		[calls],
	);
	useEffect(() => load(host), [load, host]);
	const chosen = profiles?.find(({ id }) => id === into) ?? profiles?.find(({ isDefault }) => isDefault);
	function share(open: Open) {
		setSharing("tab" in open ? open.tab : "new");
		attempt(calls.bind(host, open).finally(() => setSharing(undefined)));
	}
	const words = filter.toLowerCase();
	const shown = profiles
		?.map((profile) => ({
			...profile,
			tabs: profile.tabs.filter((row) => `${row.title} ${row.url}`.toLowerCase().includes(words)),
		}))
		.filter(({ tabs }) => tabs.length > 0);
	return (
		<div className={styles.picker}>
			<div className={styles.row}>
				<select
					aria-label="Ardia on"
					value={adding ? "+" : host}
					onChange={(event) => {
						const { value } = event.target;
						setAdding(value === "+");
						if (value !== "+") setHost(value);
					}}
				>
					<option value="">Ardia on this machine</option>
					{[...new Set([...hosts, host])]
						.filter((name) => name !== "")
						.map((name) => (
							<option key={name} value={name}>
								Ardia on {name}
							</option>
						))}
					<option value="+">Another machine over SSH…</option>
				</select>
				{adding ? (
					<form
						className={styles.grow}
						onSubmit={(event) => {
							event.preventDefault();
							const name = String(new window.FormData(event.currentTarget).get("host")).trim();
							if (name === "") return;
							setHost(name);
							setAdding(false);
						}}
					>
						<input name="host" aria-label="SSH host" placeholder="SSH host, e.g. my-mac" autoComplete="off" />
						<button type="submit">Use</button>
					</form>
				) : (
					<button type="button" title="Refresh" aria-label="Refresh tabs" onClick={() => load(host)}>
						<RefreshIcon size={16} />
					</button>
				)}
			</div>
			<form
				className={styles.row}
				onSubmit={(event) => {
					event.preventDefault();
					if (filter.trim()) share({ url: addressOf(filter), profile: chosen?.id });
				}}
			>
				<input
					aria-label="Find a tab or enter an address"
					placeholder="Find a tab, or enter an address for a new one"
					autoComplete="off"
					spellCheck={false}
					value={filter}
					onChange={(event) => setFilter(event.target.value)}
				/>
				{profiles && profiles.length > 1 && (
					<select
						className={styles.into}
						aria-label="Profile for a new tab"
						title="Profile for a new tab"
						value={chosen?.id}
						onChange={(event) => setInto(event.target.value)}
					>
						{profiles.map(({ id, name }) => (
							<option key={id} value={id}>
								{name}
							</option>
						))}
					</select>
				)}
				<button type="submit" disabled={!filter.trim() || sharing !== undefined}>
					{sharing === "new" ? "Opening…" : "New tab"}
				</button>
			</form>
			{failed ? (
				<div className={styles.empty}>
					<p>{failed}</p>
					{host !== "" && hosts.includes(host) && (
						<button
							type="button"
							onClick={() => {
								attempt(calls.press("forgetHost", host));
								setHost("");
							}}
						>
							Forget {host}
						</button>
					)}
				</div>
			) : shown === undefined ? (
				<div className={styles.empty}>Reading tabs…</div>
			) : shown.length === 0 ? (
				<div className={styles.empty}>{filter ? "No tab matches." : "No web pages are open there."}</div>
			) : (
				<div className={styles.tabs}>
					{shown.map((profile) => (
						<section key={profile.id} aria-label={profile.name}>
							<h3>
								<i style={{ backgroundColor: COLORS[profile.color] ?? profile.color }} />
								<span>{profile.name}</span>
								<small>{profile.tabs.length}</small>
							</h3>
							<ul>
								{profile.tabs.map((row) => (
									<li key={row.id}>
										<button
											type="button"
											disabled={sharing !== undefined}
											title={row.url}
											onClick={() => share({ tab: row.id })}
										>
											{icons.has(row.id) ? <img src={icons.get(row.id)} alt="" /> : <PublicIcon size={16} />}
											<span>{row.title}</span>
											<small>
												{sharing === row.id ? "Opening…" : row.url.replace(/^https?:\/\/(www\.)?/, "")}
											</small>
										</button>
									</li>
								))}
							</ul>
						</section>
					))}
				</div>
			)}
			<p className={styles.note}>
				Pi sees and uses only the tab you pick, signed in as you. It stays yours in Ardia, and stays open when you
				unbind it.
			</p>
		</div>
	);
}

type SharedProps = {
	calls: Calls;
	tab: NonNullable<PaneState["tab"]>;
	live: ReturnType<typeof useLive>;
	attempt: Attempt;
};

function Shared({ calls, tab, live, attempt }: SharedProps) {
	const [draft, setDraft] = useState<string>();
	const yours = tab.control === "you";
	const press = (button: Button) => () => attempt(calls.press(button));
	const cover =
		tab.view === "starting"
			? "Connecting to the tab…"
			: tab.view === "hidden"
				? "This tab is behind another one, and Ardia can't draw it there."
				: tab.view === "closed"
					? "This tab was closed in Ardia."
					: tab.view === "lost"
						? `Trying to reach Ardia again. ${tab.problem ?? ""}`
						: undefined;
	return (
		<>
			<form
				className={styles.row}
				onSubmit={(event) => {
					event.preventDefault();
					if (!draft?.trim()) return;
					attempt(calls.navigate(addressOf(draft)).then(() => setDraft(undefined)));
				}}
			>
				<button type="button" title="Back" aria-label="Back" onClick={press("back")}>
					<ChevronLeftIcon />
				</button>
				<button type="button" title="Forward" aria-label="Forward" onClick={press("forward")}>
					<ChevronRightIcon />
				</button>
				<button type="button" title="Reload" aria-label="Reload" onClick={press("reload")}>
					<RefreshIcon size={16} />
				</button>
				<input
					aria-label="Address"
					autoComplete="off"
					spellCheck={false}
					inputMode="url"
					title={tab.title}
					value={draft ?? tab.url}
					onChange={(event) => setDraft(event.target.value)}
					onFocus={(event) => event.target.select()}
					onBlur={() => setDraft(undefined)}
				/>
				<button type="button" title="Bring this tab to the front in Ardia" onClick={press("show")}>
					Show in Ardia
				</button>
			</form>
			<div className={styles.stage}>
				<Screen canvas={live.canvas} size={live.size} send={live.send} />
				{cover && (
					<div className={styles.cover}>
						<p>{cover}</p>
						{tab.view === "hidden" && (
							<button type="button" className={styles.primary} onClick={press("show")}>
								Show in Ardia
							</button>
						)}
					</div>
				)}
			</div>
			<div className={styles.status} data-control={yours ? "you" : tab.agentBusy ? "pi" : "shared"}>
				<span>
					{yours ? "You have control · Pi is paused" : tab.agentBusy ? "Pi is using this tab" : "Shared with Pi"}
				</span>
				<button type="button" title="Pi loses this tab; it stays open in Ardia" onClick={press("unbind")}>
					Unbind
				</button>
				<button
					type="button"
					className={yours ? styles.primary : undefined}
					onClick={press(yours ? "handBack" : "take")}
				>
					{yours ? "Hand back to Pi" : "Take control"}
				</button>
			</div>
		</>
	);
}
