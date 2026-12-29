# Maintainer handover

## Scope and invariants

The supported workflow is a per-user, one-click macOS launcher around the
official `/Applications/ChatGPT.app`. It must not patch, re-sign, or replace
that bundle. The installed launcher itself is ad-hoc signed locally.

Keep these properties when making changes:

- No `SIGUSR1`, process watcher, LaunchAgent, login item, reload hook, or
  persistent helper connection. Never retrofit an already-running app.
- Verify the official signature before launch; do not add an insecure bypass.
- Use an ephemeral loopback CDP port and validate discovery against this launch.
- Apply one stylesheet to the expected primary renderer, probe it, disconnect,
  and exit. Preserve or remove the prior style on failure where possible.
- Keep the debug-endpoint risk visible: Chromium continues listening until
  the app quits. The helper disconnecting does not close that listener.
- Keep proprietary app assets out of this repository and published archives.
  The installer may copy them from the user's own installation locally.
  Sanitized screenshots supplied and approved by their owner may document the
  layout; this does not permit extracting or redistributing app-bundle assets.

## Source map

| File | Responsibility |
| --- | --- |
| `src/cdp-launcher.mjs` | Cold launch, discovery/ownership checks, renderer readiness, one-shot injection, rollback, JSON CLI result. |
| `src/codex-full-width.mjs` | Shared stylesheet, bounded WebSocket client, official-signature check, and process listing. |
| `scripts/install.sh` | Pin Node, retire the named legacy agent, stage per-user app/helper, copy local icon, sign only the new launcher. |
| `scripts/uninstall.sh` | Unload the named legacy agent and remove only this launcher's artifacts. |
| `test/` | Portable unit tests, macOS installer tests, and an isolated Chrome geometry fixture. |

The launcher checks for the exact main executable, including launches with
arguments. It refuses an existing instance, verifies the expected OpenAI
signature identifier/team, removes only a regular stale `DevToolsActivePort`
file, and starts the official executable with:

```text
--remote-debugging-address=127.0.0.1
--remote-debugging-port=0
```

It reads fresh discovery data at
`~/Library/Application Support/Codex/DevToolsActivePort`. The browser endpoint
must match that file's port and browser UUID, and `lsof` must attribute the
loopback listener to the PID just launched. Renderer discovery must yield
exactly one `page` at `app://-/index.html`, using the expected same-port
loopback WebSocket path without credentials or extra URL components.

The renderer must have a head, body, and `data-codex-window-type="electron"`.
Injection replaces the fixed `local-codex-full-width-style-v1` style element.
The immediate probe checks the two computed width variables are `90%`. This
is deliberately a narrow compatibility check, not visual acceptance.
Connections and requests have deadlines and close on success or failure.
Injection failure attempts to restore the prior style, but a crashed renderer
can prevent rollback. The app is not automatically terminated on failure.

## Layout contract

The body sets conversation and adjacent-composer maximum-width variables to
`90% !important`. That preserves 5% outer gutters within the available region,
plus native content padding. Do not turn it into a global `100vw` override.
Center the Markdown table block and let its intrinsic width grow from the
reading column to the full inner transcript width. The wrapper and table fill
that block. Keep any overflow inside the native horizontal scroller. Diagrams
and media keep native wide-block limits.

Codex uses the larger of 18px and the configured chat font size, with a
1.65× line height for message text. The reading column is 59.6 times that
font size: 1,072.8 CSS px at 18px (about 1,180 displayed at 110% zoom).
Center the thread input on the same column without resizing its padded
footer or changing the input font. On New Chat, the suggestions and composer
sit in separate padded rows. Set their shared width limit on the home layout,
including both padding edges so the usable width matches the text column.
Center regular rows as a unit.
For mixed replies, center only their text and cards: tables, code, and diffs
can also appear inside list items. Dot uses a separate 48em / 1.8× fallback. In
Dot's redesigned chat, use `--color-background-dot-message` on incoming text
bubbles only. Fall back to the native row color if the theme token is missing.
Do not change the shared hover color or override outgoing bubbles.

If intentionally changing the 90% policy, update both CSS variables in
`FULL_WIDTH_CSS`, the hard-coded `90%` comparisons in
`buildRendererInjection()` in `src/cdp-launcher.mjs`, and the matching unit and
geometry assertions. Changing only the two CSS declarations makes the launcher
reject its own width probe. Revalidate gutters, composer, tables, and panels.

When an inline summary panel is open, reserve 316px once on that chat's
transcript and footer, clearing the native shift. In split view, the floating
summary is mounted outside the page. Match the open popover and the active
page's pressed summary toggle, then reserve space above the scroll viewport
using the native scroll edge. Size the summary to the chat anchor, accounting
for zoom. Inactive pages and Dot's profile must not move the chat.

The stylesheet also uncaps the recognized 320px title descendant and makes
the semantic app header opaque. These selectors and dimensions depend on
private DOM/CSS internals and can change with each app update.

Only the existing document is styled. SPA navigation retains that document's
style element. Full reloads, renderer replacement, and new windows are outside
the persistence contract. Do not “fix” those limits by silently adding hooks
or a daemon.

## Verification before release

Run all three test lanes described in [CONTRIBUTING.md](../CONTRIBUTING.md).
The integration test reads an installed app stylesheet into a synthetic
native-class fixture in an isolated headless Chrome profile. It does not
exercise real Codex startup, the live DOM, authentication, or actual chats.
A passing CI or fixture run must not be called live-app verification.

Then explicitly perform a manual cold-start acceptance pass on macOS. This
requires quitting the user's app and should never be done without their
agreement if it would interrupt work.

1. Record macOS, Node, official app version/build, and repository commit.
2. Preview the installer, install, and confirm the official bundle still
   passes `codesign --verify --deep --strict /Applications/ChatGPT.app`.
3. Fully quit with `Cmd-Q`, launch **Codex Full Width**, and check the success
   JSON in `launcher.log`. Check no helper/watcher remains after injection.
4. Use non-sensitive samples: a paragraph, a short comparison table, and a
   dense table. At wide and narrow window sizes, check the short table's edges
   against the paragraph and the dense table's bounds against the transcript.
   Check that any sideways scrolling is local to the table, not the chat.
   At the same pane width and zoom, compare both edges of the New Chat
   input, project picker, and suggestions with the thread's reading column.
5. Open/close the summary panel. Check prose and tables do not overlap it.
   With an editor beside a narrow chat, scroll the floating summary and
   conversation separately, then close the summary and check the chat expands.
   Scroll under the header and check it remains opaque. Open a task with a
   long title and check the intended title cap is removed without broken controls.
6. Navigate to another conversation. Check the same document remains styled.
   Confirm the documented limitation for full reload/new windows; fully quit
   and relaunch to restore styling.
7. Try the launcher while the app is already running: it must refuse without
   signaling or attaching. Check errors are visible and no helper is retained.
8. Quit completely and open the stock icon: check the stock layout returns and
   the previous debug listener is gone. Check uninstall dry-run targets, then
   test removal in a disposable installation or with explicit user agreement.

In release notes, distinguish lanes as `pass`, `fail`, or `not run`, with the
tested versions and date. Do not invent a last-known-good app version from a
fixture comment or source inspection. There is no memory/freeze guarantee.

## Updating and retiring old installations

Source changes do not update installed copies. Rerun `bash scripts/install.sh`
after pulling a change, changing Node's resolved executable, or refreshing the
icon snapshot; then completely quit/relaunch the app.

The installer disables and unloads only `local.codex-full-width.helper` and
removes its named plist. This retires an older inspector-signaling watcher;
that workflow is not shipped or supported here. Do not suggest reviving it.
If unloading cannot be safely confirmed, installation/removal stops before
replacing/removing the helper artifacts. Do not tell users to bypass that gate.

The first public repository is macOS-only. Historical Windows experimentation
is not a supported or distributed alternative. Any future platform support
needs its own launcher, security review, tests, and real-app acceptance.
