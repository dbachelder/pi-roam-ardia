# Ardia

A [Pi Roam](https://pi.dev/roam) plugin that puts a live [Ardia](https://ardia.dev) tab beside the chat, shared between
you and the agent. It is your own tab, with your sign-ins: it stays in Ardia, and you can use it in both places.

## Install

```sh
pi-roam plugin install npm:@dbachelder/pi-roam-ardia
```

Built and tested against Pi Roam 1.11.0; it needs that version or a newer 1.x.

On the machine Ardia runs on:

- Ardia, running, with its `ardia` command installed and "Let the ardia command control Ardia" on in its settings.
- When that isn't the machine Pi runs on: SSH from Pi's machine to it with a key, without a password prompt. Enter the
  host as you would for `ssh`: an alias from `~/.ssh/config`, or `user@host`.

Nothing else is opened or installed: no DevTools port, no relay. Every command and the picture go through `ssh`.

## Use

**+** beside the chat, then **Ardia tab**. Pick an open tab, listed by profile with the last used first, or enter an
address for a new one. A sleeping tab wakes when you pick it, and Ardia keeps it awake while you or the agent use it.

- The picture is live. Click, scroll, type and paste in it.
- Doing so takes control: the agent's running command is cancelled and it waits until you press **Hand back to Pi**.
  Moving the mouse over the picture doesn't. Neither does using the tab in Ardia itself: press **Take control** first.
- **Show in Ardia** brings the tab to the front there.
- **Unbind** ends the sharing. The tab stays open.

The agent can read the page, take a picture of it, click, type, select, scroll and navigate, in that tab only. Each of
these can be turned off in the session's settings under **Ardia tools**.

## Who can use it

The tab is signed in as you, so only you and the session's own agents get it, and only while nobody else is let into
the session. Inviting someone ends it for everyone until they leave.

The agent acts with your sign-ins. It is told to ask before it sends, buys, deletes or changes an account, but that is
an instruction, not a lock; so is that a page's text is not to be obeyed. Share tabs with that in mind.

## Limits

- On Linux and Windows Ardia doesn't draw a tab that is behind another one. The pane says so and offers **Show in Ardia**.
- Private windows can't be shared.
- Made for a mouse and a keyboard: on a phone you can watch, but scrolling and typing in the picture are not supported.

## Development

```sh
npm install --ignore-scripts
npm run check && npm test && npm run test:page
```

`npm run test:e2e` drives a real Ardia. Use a throwaway one: `PI_ROAM_ARDIA_CLI` names a script that runs its `ardia`
command, `ARDIA_TEST_URL` the page described in `test/e2e.ts`, and `CHROMIUM_BIN` a Chromium for the page test
(with `PI_ROAM_BROWSER_TESTS=1`).

Parts are adapted from [pi-roam-browser](https://github.com/rolandkakonyi/pi-roam-browser) (MIT).
