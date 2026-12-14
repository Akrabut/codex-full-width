# Troubleshooting

Start by fully quitting Codex with `Cmd-Q` and opening **Codex Full Width**
again. Closing a window alone is not a quit. After any launch failure, the
official app may still be running and its debugging endpoint may remain open;
quit it before retrying or returning to the stock app.

## Logs

```bash
tail -n 20 "$HOME/Library/Application Support/CodexFullWidth/launcher.log"
tail -n 20 "$HOME/Library/Application Support/CodexFullWidth/launcher.error.log"
```

Successful helper runs append a JSON result with `ok`, `pid`, `port`, and a
width `probe` to `launcher.log`. The wrapper replaces `launcher.error.log`
each launch and shows a bounded excerpt in an alert on failure. A successful
probe does not check every visual layout. Inspect logs before sharing; do not
post account details, conversations, profile files, or private app data.

## Common errors

The following messages are emitted by the helper or installer; a JSON result
may also include a short `code`.

| Message or symptom | What to do |
| --- | --- |
| `Codex is already running. Quit it, then open Codex Full Width.` (`app-already-running`) | Use `Cmd-Q`, wait for the app to exit, then open the launcher. Do not kill or signal arbitrary processes. |
| `Node.js 22 or newer is required to install Codex Full Width.` | Install Node 22+ and make `node` available in the terminal used for installation. Check `node --version` and rerun the installer. |
| `Node.js 22 or newer with fetch, AbortSignal.timeout, and WebSocket is required.` | The selected runtime lacks required APIs. Use a supported modern Node runtime and reinstall. |
| `Node executable is missing: …`, or a launch alert says the pinned executable was not found | A Node upgrade/removal may have invalidated its saved path. Make the new Node executable available on `PATH` and rerun `bash scripts/install.sh`. |
| `The official ChatGPT app icon is missing: …` | Check the official app is installed at `/Applications/ChatGPT.app`. A renamed/moved bundle or changed internal assets is unsupported. |
| `ChatGPT.app is not the expected OpenAI-signed application` | Use the genuine, unmodified official app at the expected path. Do not disable the signature check, patch the bundle, or ad-hoc re-sign it. Report an official-app identity change for review. |
| `Codex did not publish a fresh DevToolsActivePort` (`cdp-unavailable`) | Fully quit and retry once. The app may have stopped supporting this debugging startup path. If it repeats, use the stock app and report the versions/error. |
| `DevToolsActivePort is not a regular file` | Do not replace it with a symlink or remove broad profile folders. Quit and report the precise error; discovery must remain strict. Malformed file contents are retried and can end in `cdp-unavailable`. |
| `The Codex browser endpoint does not match this launch` or `The Codex debugging port is not owned by the launched app` | Quit the app and retry. Do not attach to another port or bypass PID/UUID checks. The ownership error carries `cdp-owner-mismatch`. If persistent, use the stock app and report it. |
| `Expected exactly one primary Codex renderer`, `The primary Codex renderer was not found`, or `The Codex renderer is not ready` | The app's window or startup internals may have changed. Quit and retry once; then report the versions/error. |
| `The Codex width probe failed` (`width-probe-failed`) | The expected styling contract was not satisfied. A rollback is attempted. Quit and use the stock app; report it instead of forcing injection. |
| A `Timed out …` error (`cdp-timeout`) | Startup or a protocol operation did not finish in time. Quit and retry once. Repeated failures need investigation, not longer unbounded waits. |
| `Failed to unload legacy LaunchAgent: …` or `Could not confirm legacy LaunchAgent removal: …` | Run from the logged-in user's terminal without `sudo`. Preserve the error for a maintainer. Do not bypass the cleanup check or restart the retired watcher. |

## The app opens, but the layout looks stock

- Confirm you opened `~/Applications/Codex Full Width.app`, not the ordinary
  icon. The ordinary icon is only a stock-layout test after a complete quit.
- Look for the latest success/error in the logs. The helper deliberately does
  not attach to a running instance.
- Full document reloads, renderer crashes, and new windows lose or may lack
  the one-shot style. Completely quit and relaunch through the helper.
- A setting named **Full width pages**, where present, has been separate from
  conversation width in some app versions. It is not a reliable substitute
  for this launcher's chat styling.

## Width, tables, summary panels, or titles look wrong

The intended chat/composer width is 90% of the available conversation area,
not the whole window. The 5% outer gutters are intentional; native padding
and the summary-panel reserve further reduce usable inner width. Small tables
match the reading column. Wider tables can expand to the inner region and
scroll horizontally inside it. Codex replies and activity cards share a narrower
centered column (about 110 English characters per line). At 19px the column
is at most 1,007 CSS pixels wide; zoom and larger font settings increase the
displayed size. Code and other wide blocks retain the app's native limits.

Private CSS variables/selectors can change without notice. Collect a minimal,
non-sensitive reproduction at the affected window size, app version/build,
Node version, and repository revision. Describe whether prose, the composer,
the table, the panel, or the title is wrong. Do not publish screenshots with
private conversations. Revert to the stock app until compatibility is checked.

## Dock icon does not match

The icon is copied from your local official installation when installing. It
is not synchronized afterward. Rerun the installer after changing the official
app's selected icon or light/dark appearance. macOS may cache Dock icons; remove
and re-add the launcher Dock shortcut if necessary. Do not add extracted icons
to the repository.

## Remove or reinstall

```bash
bash scripts/uninstall.sh --dry-run
bash scripts/uninstall.sh
bash scripts/install.sh --dry-run
bash scripts/install.sh
```

Uninstall removes this launcher's app, support directory/logs, and named legacy
plist, not the official app/profile. It does not stop an already running app
or immediately remove the in-memory style. Quit completely and reopen the
ordinary app afterward. The installer/uninstaller previews do not change files.

This launcher is not a diagnosed fix for app freezes or excessive memory use.
If either occurs, quit and compare against a fresh stock launch; report the
observations separately from whether the width probe passed.
