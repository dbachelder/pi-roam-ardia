import { bool, nullable, str } from "@earendil-works/pi-roam/v1";
import {
	AddIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	CloseIcon,
	DrawIcon,
	PublicIcon,
	RefreshIcon,
	usePageSlot,
} from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { PaneState, Picked, Place, ProfileTabs, TabIcon } from "./contract.ts";
import styles from "./pane.module.css";
import { KeyboardButton, PhoneField } from "./phone-keyboard.tsx";
import { Screen } from "./screen.tsx";
import { useLive } from "./use-live.ts";
import { ardiaWeb } from "./web-plugin.ts";
import { clampZoom, scaleOf, ZoomControl, ZoomSlot } from "./zoom.tsx";

type Button = "unbind" | "pause" | "resume" | "back" | "forward" | "reload" | "show" | "forgetHost";

/** One of Pi Roam's machines the person may use. */
export type MachineChoice = { readonly at: Place; readonly name: string; readonly offline: boolean };

type Open = { tab: string } | { url: string; profile?: string };

/** The server's methods as the pane calls them; each rejects with words for the person. */
export type Calls = {
	attach(): Promise<string>;
	tabs(at: Place): Promise<readonly ProfileTabs[]>;
	icons(at: Place): Promise<readonly TabIcon[]>;
	bind(at: Place, open: Open): Promise<void>;
	press(button: Button, at?: Place): Promise<void>;
	navigate(url: string): Promise<void>;
	/** The element at a point of the page. */
	pick(x: number, y: number): Promise<Picked>;
};

/** Sends the agent a comment on `picked`; `viewport` is how wide the page is. */
export type Comment = (picked: Picked, comment: string, viewport: number) => Promise<void>;

/** What was typed as an address: http for this machine's own servers, else https. */
export function addressOf(typed: string): string {
	const text = typed.trim();
	if (/^https?:\/\//i.test(text)) return text;
	return /^(localhost|127\.0\.0\.1|\[::1\])([:/?#]|$)/i.test(text) ? `http://${text}` : `https://${text}`;
}

type PaneProps = { calls: Calls; comment: Comment; machines: readonly MachineChoice[] };

export function ArdiaPane({ calls, comment, machines }: PaneProps) {
	const live = useLive(calls.attach);
	const [problem, setProblem] = useState("");
	/** The list shown over the shared tab, to share another one or a new one instead. */
	const [picking, setPicking] = useState<"another" | "new">();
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
				<Picker calls={calls} machines={machines} hosts={state.hosts} attempt={attempt} />
			) : (
				<div className={styles.body}>
					{/* Kept while the list covers it: a page at rest sends no new picture. */}
					<div className={styles.body} inert={picking !== undefined}>
						<Shared
							key={`${state.tab.at} ${state.tab.id}`}
							calls={calls}
							comment={comment}
							tab={state.tab}
							live={live}
							attempt={attempt}
							pick={setPicking}
						/>
					</div>
					{picking && (
						<Picker
							calls={calls}
							machines={machines}
							hosts={state.hosts}
							attempt={attempt}
							over={{ ...state.tab, picking, close: () => setPicking(undefined) }}
						/>
					)}
				</div>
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

/** The icons read on this page, by place, and how long they are good for. */
const readIcons = new Map<Place, { at: number; icons: ReadonlyMap<string, string> }>();
const ICONS_MS = 60_000;
/** How long after a failure the list is asked for again. */
const AGAIN_MS = 4000;

/** Where the person last shared a tab from, kept on this device. */
const Last = ardiaWeb.pageSlot<Place | null>("place", {
	initial: null,
	stored: { version: 1, schema: nullable(str()) },
});

type PickerProps = {
	calls: Calls;
	/** The session's own first. */
	machines: readonly MachineChoice[];
	/** Places over ssh used before. */
	hosts: readonly Place[];
	attempt: Attempt;
	/** The shared tab the list lies over, if any, and how to go back to it. */
	over?: { id: string; at: Place; picking: "another" | "new"; close: () => void };
};

function Picker({ calls, machines, hosts, attempt, over }: PickerProps) {
	const [last, setLast] = usePageSlot(Last);
	const [picked, setPicked] = useState(over?.at);
	// Until the person picks a place, the first that answers: the last used, the session's own machine, then the others.
	const [order] = useState(() => {
		const online = machines.filter(({ offline }) => !offline).map(({ at }) => at);
		const known = last !== null && (online.includes(last) || hosts.includes(last));
		return known ? [last, ...online.filter((at) => at !== last)] : online;
	});
	const [skipped, setSkipped] = useState(0);
	const at = picked ?? order[skipped] ?? machines[0]?.at ?? "";
	const next = picked === undefined && skipped + 1 < order.length;
	const box = useRef<HTMLInputElement>(null);
	const covers = over !== undefined;
	useEffect(() => {
		if (covers) box.current?.focus();
	}, [covers]);
	const [adding, setAdding] = useState(false);
	const [profiles, setProfiles] = useState<readonly ProfileTabs[]>();
	/** By tab id. */
	const [icons, setIcons] = useState<ReadonlyMap<string, string>>(new Map());
	/** The profile a new tab opens in, once one was picked. */
	const [into, setInto] = useState<string>();
	const [failed, setFailed] = useState("");
	/** What each place last said instead of its tabs. */
	const [problems, setProblems] = useState<ReadonlyMap<Place, string>>(new Map());
	/** The tab being shared, or "new". */
	const [sharing, setSharing] = useState<string>();
	const [filter, setFilter] = useState("");
	const load = useCallback(
		(from: Place) => {
			setProfiles(undefined);
			setFailed("");
			let current = true;
			const said = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));
			calls.tabs(from).then(
				(read) => current && setProfiles(read),
				(reason: unknown) => {
					if (!current) return;
					setProblems((known) => new Map(known).set(from, said(reason)));
					if (next) setSkipped((count) => count + 1);
					else setFailed(said(reason));
				},
			);
			return () => {
				current = false;
			};
		},
		[calls, next],
	);
	useEffect(() => (at === "" ? setFailed("There is no machine you may use here.") : load(at)), [load, at]);
	// A machine that slept or an Ardia that was closed comes back by itself: ask again, quietly, until one answers.
	useEffect(() => {
		if (!failed || at === "") return;
		let current = true;
		let timer: ReturnType<typeof setTimeout>;
		const again = async () => {
			for (const from of document.hidden ? [] : picked === undefined && order.length > 0 ? order : [at]) {
				const read = await calls.tabs(from).catch(() => undefined);
				if (!current) return;
				if (read === undefined) continue;
				if (from !== at) return setSkipped(order.indexOf(from));
				setFailed("");
				return setProfiles(read);
			}
			timer = setTimeout(again, AGAIN_MS);
		};
		timer = setTimeout(again, AGAIN_MS);
		return () => {
			current = false;
			clearTimeout(timer);
		};
	}, [failed, at, picked, order, calls]);
	// After the list, which is as good without them: a globe stands in. Reading them takes the machine a few seconds.
	const listed = profiles !== undefined;
	useEffect(() => {
		const known = readIcons.get(at);
		setIcons(known?.icons ?? new Map());
		if (!listed || (known !== undefined && Date.now() - known.at < ICONS_MS)) return;
		let current = true;
		calls.icons(at).then(
			(read) => {
				const icons = new Map(read.flatMap(({ icon, tabs }) => tabs.map((tab) => [tab, icon] as const)));
				readIcons.set(at, { at: Date.now(), icons });
				if (current) setIcons(icons);
			},
			() => {},
		);
		return () => {
			current = false;
		};
	}, [calls, at, listed]);
	const chosen = profiles?.find(({ id }) => id === into) ?? profiles?.find(({ isDefault }) => isDefault);
	function share(open: Open) {
		setSharing("tab" in open ? open.tab : "new");
		attempt(
			calls
				.bind(at, open)
				.then(() => {
					setLast(at);
					over?.close();
				})
				.finally(() => setSharing(undefined)),
		);
	}
	const words = filter.toLowerCase();
	const shown = profiles
		?.map((profile) => ({
			...profile,
			tabs: profile.tabs.filter((row) => `${row.title} ${row.url}`.toLowerCase().includes(words)),
		}))
		.filter(({ tabs }) => tabs.length > 0);
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: Escape goes back to the tab from anywhere in the list.
		<div
			className={covers ? `${styles.picker} ${styles.over}` : styles.picker}
			onKeyDown={(event) => {
				if (event.key !== "Escape" || !over) return;
				event.stopPropagation();
				over.close();
			}}
		>
			<div className={styles.row}>
				<select
					aria-label="Machine"
					value={adding ? "+" : at}
					onChange={(event) => {
						const { value } = event.target;
						setAdding(value === "+");
						if (value !== "+") setPicked(value);
					}}
				>
					{machines.map((machine) => (
						<option key={machine.at} value={machine.at} disabled={machine.offline}>
							{machine.name}
							{machine.offline && " (offline)"}
						</option>
					))}
					{[...new Set([...hosts, at])]
						.filter((place) => place.startsWith("ssh:"))
						.map((place) => (
							<option key={place} value={place}>
								{place.slice(4)} (SSH)
							</option>
						))}
					<option value="+">Another host over SSH…</option>
				</select>
				{adding ? (
					<form
						className={styles.grow}
						onSubmit={(event) => {
							event.preventDefault();
							const name = String(new window.FormData(event.currentTarget).get("host")).trim();
							if (name === "") return;
							setPicked(`ssh:${name}`);
							setAdding(false);
						}}
					>
						<input name="host" aria-label="SSH host" placeholder="SSH host, e.g. my-mac" autoComplete="off" />
						<button type="submit">Use</button>
					</form>
				) : (
					<button type="button" title="Refresh" aria-label="Refresh tabs" onClick={() => load(at)}>
						<RefreshIcon size={16} />
					</button>
				)}
				{over && (
					<button
						type="button"
						className={styles.end}
						title="Back to the shared tab"
						aria-label="Back to the shared tab"
						onClick={over.close}
					>
						<CloseIcon size={16} />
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
					ref={box}
					aria-label="Find a tab or enter an address"
					placeholder={
						over?.picking === "new"
							? "Enter an address for the new tab"
							: "Find a tab, or enter an address for a new one"
					}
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
					{picked === undefined && order.length > 1 ? (
						<>
							<p>No Ardia answered on your machines.</p>
							{order.map((place) => (
								<p key={place}>
									<strong>{machines.find((machine) => machine.at === place)?.name ?? place.slice(4)}</strong>:{" "}
									{problems.get(place)}
								</p>
							))}
						</>
					) : (
						<p>{failed}</p>
					)}
					{at !== "" && <p>Trying again every few seconds.</p>}
					{hosts.includes(at) && (
						<button
							type="button"
							onClick={() => {
								attempt(calls.press("forgetHost", at));
								setPicked(undefined);
							}}
						>
							Forget {at.slice(4)}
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
						<Profile key={profile.id} profile={profile} at={at} open={words !== ""}>
							{profile.tabs.map((row) => (
								<li key={row.id}>
									<button
										type="button"
										aria-current={over?.at === at && over.id === row.id ? "true" : undefined}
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
						</Profile>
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

/** Whether a profile's tabs show, kept on this device. */
const Folds = ardiaWeb.pageSlot<boolean>("profile", { initial: true, stored: { version: 1, schema: bool() } });

type ProfileProps = {
	profile: ProfileTabs;
	at: Place;
	/** Open whatever was chosen: a search shows every match. */
	open: boolean;
	children: ReactNode;
};

function Profile({ profile, at, open, children }: ProfileProps) {
	const [chosen, setChosen] = usePageSlot(Folds, `${at} ${profile.id}`);
	const shows = open || chosen;
	return (
		<section aria-label={profile.name}>
			<h3>
				<button type="button" aria-expanded={shows} disabled={open} onClick={() => setChosen(!chosen)}>
					<i style={{ backgroundColor: COLORS[profile.color] ?? profile.color }} />
					<span>{profile.name}</span>
					<small>{profile.tabs.length}</small>
					<ChevronRightIcon size={16} />
				</button>
			</h3>
			{shows && <ul>{children}</ul>}
		</section>
	);
}

type NoteProps = {
	/** None until an element is picked. */
	picked: Picked | undefined;
	send: (comment: string) => Promise<void>;
	close: () => void;
};

/** Under the picture while the person comments on an element. */
function Note({ picked, send, close }: NoteProps) {
	const [sending, setSending] = useState(false);
	if (!picked)
		return (
			<div className={styles.comment}>
				<p>Pick the element to comment on.</p>
				<button type="button" onClick={close}>
					Cancel
				</button>
			</div>
		);
	return (
		<form
			className={styles.comment}
			onSubmit={(event) => {
				event.preventDefault();
				const comment = String(new window.FormData(event.currentTarget).get("comment")).trim();
				if (!comment || sending) return;
				setSending(true);
				send(comment).finally(() => setSending(false));
			}}
		>
			<textarea
				ref={(field) => field?.focus()}
				name="comment"
				rows={2}
				required
				disabled={sending}
				aria-label="Comment"
				placeholder="What should Pi do about it?"
				onKeyDown={(event) => {
					if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
					event.preventDefault();
					event.currentTarget.form?.requestSubmit();
				}}
			/>
			<button type="button" onClick={close}>
				Cancel
			</button>
			<button type="submit" className={styles.primary} disabled={sending}>
				{sending ? "Sending…" : "Send to Pi"}
			</button>
		</form>
	);
}

type SharedProps = {
	calls: Calls;
	comment: Comment;
	tab: NonNullable<PaneState["tab"]>;
	live: ReturnType<typeof useLive>;
	attempt: Attempt;
	/** Shows the list of tabs over this one. */
	pick: (what: "another" | "new") => void;
};

function Shared({ calls, comment, tab, live, attempt, pick }: SharedProps) {
	const [draft, setDraft] = useState<string>();
	const [zoom, setZoom] = usePageSlot(ZoomSlot);
	const [room, setRoom] = useState({ width: 0, height: 0 });
	const scale = scaleOf(zoom, live.size, room);
	const paused = tab.control === "paused";
	const field = useRef<HTMLTextAreaElement>(null);
	/** Commenting on an element: "choose" one, or the one picked. */
	const [note, setNote] = useState<"choose" | Picked>();
	const picked = note === "choose" ? undefined : note;
	const asking = useRef(false);
	function choose(at: { x: number; y: number }) {
		if (asking.current) return;
		asking.current = true;
		const found = calls.pick(at.x, at.y).then((pick) => setNote((now) => now && pick));
		attempt(
			found.finally(() => {
				asking.current = false;
			}),
		);
	}
	async function send(text: string) {
		const sent = comment(picked!, text, live.size.width);
		attempt(sent);
		// A comment that didn't go stays to be sent again.
		await sent.then(
			() => setNote(undefined),
			() => {},
		);
	}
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
			<div className={styles.row}>
				<button
					type="button"
					className={styles.switch}
					title="Switch to another tab"
					onClick={() => pick("another")}
				>
					<span>{tab.title || tab.url || "Tab"}</span>
					<ChevronRightIcon size={16} />
				</button>
				<button type="button" title="New tab" aria-label="New tab" onClick={() => pick("new")}>
					<AddIcon />
				</button>
				<button
					type="button"
					title="Comment on an element of the page"
					aria-label="Annotate"
					aria-pressed={note !== undefined}
					onClick={() => setNote(note === undefined ? "choose" : undefined)}
				>
					<DrawIcon size={18} />
				</button>
				<ZoomControl zoom={zoom} scale={scale} set={setZoom} />
			</div>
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
				<Screen
					canvas={live.canvas}
					size={live.size}
					scale={scale}
					onZoom={(to) => setZoom(clampZoom(to))}
					onRoom={setRoom}
					cursor={tab.cursor}
					send={live.send}
					onPick={note === "choose" ? choose : undefined}
					outline={picked?.region}
				/>
				<PhoneField field={field} send={live.send} />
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
			{note && <Note picked={picked} send={send} close={() => setNote(undefined)} />}
			<div className={styles.status} data-control={paused ? "paused" : tab.agentBusy ? "pi" : "shared"}>
				<span>{paused ? "Pi is paused" : tab.agentBusy ? "Pi is using this tab" : "Shared with Pi"}</span>
				<KeyboardButton field={field} />
				<button type="button" title="Pi loses this tab; it stays open in Ardia" onClick={press("unbind")}>
					Unbind
				</button>
				<button
					type="button"
					className={paused ? styles.primary : undefined}
					title={paused ? undefined : "Pi stops in this tab until you let it go on"}
					onClick={press(paused ? "resume" : "pause")}
				>
					{paused ? "Resume Pi" : "Pause Pi"}
				</button>
			</div>
		</>
	);
}
