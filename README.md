# Codex Full Width

A small, unofficial macOS launcher for a wider Codex conversation layout. It
opens your existing, signed app and applies one stylesheet in memory; it does
not modify the official app bundle.

Codex replies, activity rows, preview cards, and the thread input box share
one centered column. The New Chat input, project picker, and suggestions
use that same width. Resource cards, including grouped chats, align their
outer borders with the text unless the app sets a narrower limit.
Messages use at least 18px text with 1.65× line spacing.
At 18px the column fits roughly 125 English characters per line and reaches
about 1,180 displayed pixels at 110% zoom. It shrinks in narrower windows.
The launcher leaves app zoom and input text size alone. Your prompts align
to the right edge and use up to 84% of the column.

Simple Markdown tables line up with the text. Tables with more content
expand only as far as needed, up to the available transcript width. If the
columns still can't fit, you can scroll sideways inside the table.

In split view, the floating summary scrolls independently above the chat
without covering messages or narrowing the conversation. Closing it returns
the space to the chat. Pinned summaries stay beside the conversation.

Code and diffs keep the wider 90% layout, with native padding. The stylesheet
also removes a narrow task-title cap and gives the fixed header an opaque
background. Dot keeps its separate 48em prose cap and 1.8× line spacing.
In Dot's redesigned chat, incoming text bubbles use the theme's translucent
background. Outgoing messages, large emoji, and attachment cards keep their
native styling.

## Before and after

Real screenshots from the owner's Codex, with private text covered by opaque
redaction blocks. Click either image to view it at full resolution.

| Before: narrow conversation column | After: wider conversation and composer |
| --- | --- |
| [![Codex before: narrow conversation column, with private text redacted](docs/images/before.png)](docs/images/before.png) | [![Codex after: wider conversation and composer, with private text redacted](docs/images/after.png)](docs/images/after.png) |

These historical screenshots show different content and window heights, not a
controlled same-content comparison. The after image uses the earlier 80%
preset and predates the prose cap; today's outer layout uses 90%. No cropping,
scaling, or AI regeneration was applied to the source images. See
[image provenance](docs/images/README.md).

## Before you install

- macOS only. This release does not ship a Windows helper or offer tested
  Windows support.
- Node.js 22 or newer must be on your terminal's `PATH` when installing.
- This release targets the official OpenAI-signed app at
  `/Applications/ChatGPT.app`, with executable `Contents/MacOS/ChatGPT`.
  Different bundle paths, including `Codex.app`, are not supported; do not
  rename or re-sign an app to bypass these checks.
- This depends on unsupported app internals and can break after an update.

**Security tradeoff:** this launcher starts the app with a random loopback
Chromium debugging port. That endpoint remains open for the app's entire
lifetime, even after the helper disconnects and exits. Other local processes
may use it to control the app, execute code in its renderer, and access chat
data. A random port and loopback binding are not authentication. If that risk
is unacceptable, use the stock app. Fully quit the app to close the endpoint.
Read [SECURITY.md](SECURITY.md) before installing.

## Install

Download the repository ZIP and extract it, or clone it:

```bash
git clone https://github.com/Akrabut/codex-full-width.git
cd codex-full-width
```

Then run these commands from the repository directory:

```bash
node --version
bash scripts/install.sh --dry-run
bash scripts/install.sh
```

Do not use `sudo`. No npm dependencies need installing. The installer creates:

- `~/Applications/Codex Full Width.app`
- `~/Library/Application Support/CodexFullWidth/` with the helper and logs

It pins the resolved Node executable so Finder and Dock launches do not depend
on your shell's `PATH`. Rerun the installer if a Node upgrade removes or changes
that path. The installer also disables, unloads, and removes the specifically
named legacy `local.codex-full-width.helper` LaunchAgent, if present. It does
not install a watcher, login item, or background service.

## Use

1. Quit Codex completely with `Cmd-Q`; closing its window is not enough.
2. Open `~/Applications/Codex Full Width.app` in Finder.
3. Optionally drag that launcher to the Dock.

Your existing account, conversations, projects, and settings remain in the
official app's profile. If the app is already running, the launcher refuses to
attach and asks you to quit it first.

Normal in-app conversation navigation retains the style. A full renderer
reload, renderer crash/replacement, or new window does not reliably retain it.
Quit completely and reopen through **Codex Full Width** to reapply it. There
are no reload hooks, app-process signals, or retained helper connections.

To return to the stock layout, fully quit, then open the ordinary app icon.
Opening that icon while a styled instance is still running does not reset it.

The installer copies the official app's currently selected Dock icon locally.
This is an installation-time snapshot, not an icon watcher. Rerun the
installer after changing the selected icon or appearance to refresh it. The
repository contains no extracted OpenAI icons or app-bundle assets. The layout
examples are sanitized, user-provided screenshots published with permission.

In app versions that expose a **Full width pages** setting, that setting has
been separate from chat width; its behavior may change in later versions.

## Limits and checks

This is an unsupported local customization, not an OpenAI product setting or
an OpenAI-endorsed project. Signature, endpoint, renderer, and width checks
refuse unexpected conditions rather than bypassing them. A passing width
probe is not proof that every visual layout works. A failed launch may leave
the official app running with its debugging port open; quit it before retrying.

The helper exits after bounded startup checks and one-shot injection. This
reduces persistent companion work, but does not guarantee lower memory use or
prevent app freezes.

```bash
npm test
```

For local macOS and isolated-browser checks, see [CONTRIBUTING.md](CONTRIBUTING.md).
For errors and logs, see [Troubleshooting](docs/TROUBLESHOOTING.md). Maintainers
should read the [handover](docs/HANDOVER.md), including the real-app checklist.
The initial snapshot's [verification record](docs/VERIFICATION.md) lists tested
versions and the live-app acceptance gap.

## Uninstall

Quit Codex first, then preview and remove only this launcher's files:

```bash
bash scripts/uninstall.sh --dry-run
bash scripts/uninstall.sh
```

This removes the launcher, its support directory and logs, and the named legacy
LaunchAgent file. It does not remove the official app or its account/chat data.
It does not stop a running app: quit and reopen the ordinary app to clear an
active style and close its debugging endpoint.

## License

[MIT](LICENSE). OpenAI and Codex names belong to their respective owners; the
license does not grant rights to their artwork or other proprietary assets.
