# Ardia

A [Pi Roam](https://pi.dev/roam) plugin that puts a live [Ardia](https://ardia.dev) tab beside the chat, shared between
you and the agent. It is your own tab, with your sign-ins: it stays in Ardia, and you can use it in both places.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/dbachelder/pi-roam-ardia/main/screenshots/live-dark.png">
  <img alt="Pi signs up on a band's page in a live Ardia tab, a comment on its tickets button makes the button huge, and the same tab is used on a phone" src="https://raw.githubusercontent.com/dbachelder/pi-roam-ardia/main/screenshots/hero.webp" width="1000">
</picture>

## Install

```sh
pi-roam plugin install npm:@dbachelder/pi-roam-ardia
```

Or from git: `pi-roam plugin install git:github.com/dbachelder/pi-roam-ardia`.

Built and tested against Pi Roam 1.11.0; it needs that version or a newer 1.x.

On the machine Ardia runs on:

- Ardia, running, with its `ardia` command installed and "Let the ardia command control Ardia" on in its settings.
- When that isn't the machine Pi runs on: the machine connected in Pi Roam. Nothing else to set up.

The list opens on the machine you last used, then the session's own, then your others, whichever first has an Ardia that
answers. **Another host over SSH…** is for one that isn't connected in Pi Roam: enter it as you would for `ssh` (an
alias, or `user@host`). Pi's machine needs a key for it, without a password prompt.

Nothing is opened or installed on the machine: no DevTools port, no relay. Every command and the picture go through Pi
Roam's connection to it, or through `ssh`.

## Use

**+** beside the chat, then **Ardia tab**. Pick an open tab, listed by profile with the last used first, or enter an
address for a new one. A sleeping tab wakes when you pick it, and Ardia keeps it awake while you or the agent use it.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/dbachelder/pi-roam-ardia/main/screenshots/picker-light.png">
  <img alt="The list of open tabs, grouped by Ardia profile" src="https://raw.githubusercontent.com/dbachelder/pi-roam-ardia/main/screenshots/picker-dark.png" width="500">
</picture>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/dbachelder/pi-roam-ardia/main/screenshots/live-light.png">
  <img alt="A session: the chat on the left, a live Wikipedia tab from Ardia on the right" src="https://raw.githubusercontent.com/dbachelder/pi-roam-ardia/main/screenshots/live-dark.png" width="1000">
</picture>

- The tab's name at the top opens the list again, to switch to another tab; **+** beside it is for a new one. The tab
  shared before stays open.
- Profiles in the list fold.
- The picture is live. Click, scroll, type and paste in it.
- The page keeps the size it has in Ardia. **Fill pane** shows it as tall as the pane, **Whole page** all of it; or
  zoom with **−** and **+**, a pinch, or Control and the wheel. Scrolling moves over the picture first, then the page.
- You and the agent can use the page at the same time, here or in Ardia. **Pause Pi** cancels what the agent is doing
  there and keeps it off the page, reading included, until you press **Resume Pi**.
- **Annotate**, the pencil at the top: click something on the page, write a comment and send it. The agent gets it in the
  chat with a picture of the page, the element framed in red.
- **Show in Ardia** brings the tab to the front there.
- **Unbind** ends the sharing. The tab stays open.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/dbachelder/pi-roam-ardia/main/screenshots/annotate-light.png">
  <img alt="A paragraph of the page framed in red, and below it a comment about it, ready to send" src="https://raw.githubusercontent.com/dbachelder/pi-roam-ardia/main/screenshots/annotate-dark.png" width="750">
</picture>

On a phone or a tablet, tap to click, swipe to scroll and pinch to zoom. Hold, then drag, to drag something or select
text. The keyboard button at the bottom opens the phone's keyboard to type into the page.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/dbachelder/pi-roam-ardia/main/screenshots/phone-light.png">
  <img alt="The same tab on a phone" src="https://raw.githubusercontent.com/dbachelder/pi-roam-ardia/main/screenshots/phone-dark.png" width="300">
</picture>

The agent can read the page, take a picture of it, click, type, select, scroll and navigate, in that tab only. Each of
these can be turned off in the session's settings under **Ardia tools**.

## Who can use it

The tab is signed in as you, so only you and the session's own agents get it, and only while nobody else is let into
the session. Inviting someone ends it for everyone until they leave.

The agent acts with your sign-ins. It is told to ask before it sends, buys, deletes or changes an account, but that is
an instruction, not a lock; so is that a page's text is not to be obeyed. Share tabs with that in mind.

While the tab is shared, the agent can see what you type into the page. Press **Pause Pi** before you enter a password or
anything else it shouldn't see, and resume once it is off the page.

## Limits

- On Linux and Windows Ardia doesn't draw a tab that is behind another one. The pane says so and offers **Show in Ardia**.
- Ardia admits eight connections at once, other programs' included, and a tab in use takes up to three. When it is full,
  the plugin waits up to five seconds for a free one, then says so.
- Private windows can't be shared.

## Development

```sh
npm install --ignore-scripts
npm run check && npm test && npm run test:page
```

To release, raise the version in `package.json` (and its lockfile) and `plugin.json`, and add its section to
`CHANGELOG.md`. Once that is on `main` and the checks pass, `.github/workflows/ci.yml` publishes it to npm and makes the
GitHub release.

`npm run test:e2e` drives a real Ardia. Use a throwaway one: `PI_ROAM_ARDIA_CLI` names a script that runs its `ardia`
command, `ARDIA_TEST_URL` the page described in `test/e2e.ts`, and `CHROMIUM_BIN` a Chromium for the page test
(with `PI_ROAM_BROWSER_TESTS=1`).

The pictures above come from a throwaway Ardia, with a scripted test model in the chat. They show Wikipedia's article
[Heron](https://en.wikipedia.org/wiki/Heron) (CC BY-SA 4.0).

Parts are adapted from [pi-roam-browser](https://github.com/rolandkakonyi/pi-roam-browser) by Roland Kákonyi (MIT; its
license is in `NOTICE-pi-roam-browser`), and the touch controls from
[Mario Zechner's fork](https://github.com/badlogic/pi-roam-browser) of it.
