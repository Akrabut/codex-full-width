# Contributing

Small, evidence-backed fixes are welcome. This is a macOS-only, unsupported
customization of the official app, not a replacement client. Read the
[maintainer handover](docs/HANDOVER.md) before changing launch behavior.

## Development

Use Node.js 22 or newer. There are no third-party npm dependencies.

```bash
npm test
```

The default lane is portable unit testing. On macOS, also run:

```bash
npm run test:macos
npm run test:integration
```

The macOS lane exercises installation/removal in temporary per-test roots and
requires the official local app and macOS tools. The integration lane also
requires Google Chrome at `/Applications/Google Chrome.app`. It reads the
installed app's stylesheet and runs geometry checks in isolated headless Chrome
with a temporary profile; it does not launch or inspect the real Codex session.
Temporary browser/profile cleanup is part of that test's contract. Report any
skipped tests explicitly.

Automated tests are not real-app acceptance. Use the
[manual checklist](docs/HANDOVER.md#verification-before-release) and record the
macOS, Node, official app version/build, and tested commit. Do not restart a
user's working app or uninstall their launcher without agreement.

## Change boundaries

- Keep launch checks strict. Test negative paths: running app, wrong signature,
  stale/malformed discovery, wrong PID/endpoint, ambiguous renderer, timeout,
  failed probe, and rollback/disconnection.
- Keep the helper one-shot. Do not add watchers, app signals, reload hooks,
  broad debugging origins, or silently attach to an existing process.
- Preserve the 90% outer transcript and footer. Check that the visible thread
  input and simple tables align with both edges of the reading column,
  dense tables can expand, and any horizontal scrolling stays inside the table.
  Validate actual geometry at narrow widths and with the summary panel open.
  Check fixed headers and long task titles.
- Do not modify the official bundle or include its proprietary files, icons,
  extracted stylesheet, or archive contents in a change or release.
  Tests may read the user's local installation without committing those assets.
- Sanitized user-provided screenshots may be included with explicit permission.
  Review every visible region for private data before publication. Preserve
  actual layout geometry and clearly label historical or non-controlled examples.
- Do not commit logs, private chat content, account/profile data, tokens, or personal
  machine paths. Use synthetic examples in tests and reports.
- Document behavioral and security changes. In particular, keep the lifetime
  of the app's debugging listener explicit.

## Issue and pull-request reports

Include expected/observed behavior, a minimal non-sensitive reproduction,
macOS/Node/app versions, relevant sanitized error JSON, and which test lanes
passed, failed, skipped, or were not run. For visual bugs, describe the affected
element and window size. A live-app pass, a fixture pass, and source review are
different evidence; label them accurately.

Do not work around a compatibility failure by removing signature or endpoint
checks. Stop using the launcher and investigate the changed app contract first.
Never claim a memory or freeze fix solely because the width tests pass.

Contributions are licensed under the repository's [MIT license](LICENSE).
