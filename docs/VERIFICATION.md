# Initial source-handover verification

Checked on 2026-10-18 for the initial public source snapshot (package 0.1.0).
This is an experimental source handover, not a certification of Codex versions.

## Environment

- macOS 26.6.2
- Node.js 24.14.0; portable tests also run on Node.js 22.23.3
- Official app 26.1013.40934, build 20770
- Google Chrome 155.0.8059.80 for the isolated geometry fixture

## Results

| Check | Result |
| --- | --- |
| `npm test` | 34 passed, none skipped, on both Node versions |
| `npm run test:macos` | 19 passed, none skipped; temporary installation roots only |
| `npm run test:integration` | 1 passed, none skipped; isolated Chrome profile |
| Shell/module syntax and installer/uninstaller previews | Passed |
| Official app strict signature verification | Passed; bundle not modified |

In the 1200px native-class fixture, the transcript widened from 768px to
1080px and the composer from 736px to 1048px. The table filled the 1048px inner
region. Narrow layouts, the summary obstacle, SPA navigation, expected loss on
full reload, and helper disconnection were checked. The installed stylesheet
was read locally, not redistributed.

The current width stylesheet and one-shot launcher were preserved from the
existing local implementation. The retired watcher/bootstrap entry points were
removed from the shared core before publication. The initial source snapshot
contained no private workspace history, conversation screenshots, logs, or
official app assets.

Owner-authorized, redacted historical screenshots were subsequently added to
illustrate the layout. They show different content and are not a controlled
comparison or a new real-app acceptance run. See [image provenance](images/README.md).

## Not established by these checks

No active Codex session was quit, restarted, or attached to during packaging.
A complete cold-start and real-chat visual acceptance pass was **not repeated**
for this snapshot. The fixture does not prove real startup or that current and
future app DOMs match it. Follow the [manual acceptance checklist](HANDOVER.md#verification-before-release)
on the installation you intend to use.

The [GitHub Actions workflow](../.github/workflows/test.yml) runs only the
portable suite on Ubuntu/Node 22. Check the repository's Actions tab for its
actual result; a CI pass is not installed-app acceptance. Windows support and
controlled memory/freeze benchmarks were not tested or claimed.
