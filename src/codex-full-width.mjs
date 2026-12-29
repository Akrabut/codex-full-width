import { execFile as execFileCallback, spawnSync } from "node:child_process";
import { promisify } from "node:util";

const execFile = promisify(execFileCallback);

export const MAIN_EXECUTABLE =
  "/Applications/ChatGPT.app/Contents/MacOS/ChatGPT";
const APP_BUNDLE = "/Applications/ChatGPT.app";
export class InspectorConnection {
  constructor(url, WebSocketImpl = globalThis.WebSocket, { timeoutMs = 10000 } = {}) {
    this.url = url;
    this.WebSocketImpl = WebSocketImpl;
    this.nextId = 1;
    this.pending = new Map();
    this.socket = null;
    this.timeoutMs = timeoutMs;
    this.isClosed = false;
    this.connectReject = null;
    this.connectTimer = null;
    this.closed = new Promise((resolve) => {
      this.resolveClosed = resolve;
    });
  }

  connect() {
    return new Promise((resolve, reject) => {
      if (this.socket || this.isClosed) {
        reject(new Error("Inspector connection is already open or closed"));
        return;
      }
      const socket = new this.WebSocketImpl(this.url);
      this.socket = socket;
      this.connectReject = reject;
      this.connectTimer = setTimeout(() => {
        this.close(Object.assign(new Error("Inspector connection timed out"), { code: "cdp-timeout" }));
      }, this.timeoutMs);
      socket.onopen = () => {
        if (this.isClosed) return;
        clearTimeout(this.connectTimer);
        this.connectReject = null;
        resolve();
      };
      socket.onerror = () => this.close(new Error("Inspector WebSocket failed"));
      socket.onmessage = (event) => {
        let message;
        try {
          message = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (!message.id) return;
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) {
          pending.reject(new Error(message.error.message ?? "Inspector error"));
          return;
        }
        if (message.result?.exceptionDetails) {
          pending.reject(
            new Error(
              message.result.exceptionDetails.exception?.description ??
                message.result.exceptionDetails.text ??
                "Inspector evaluation failed",
            ),
          );
          return;
        }
        pending.resolve(message.result);
      };
      socket.onclose = () => this.finish(new Error("Inspector WebSocket closed"));
    });
  }

  finish(error) {
    if (this.isClosed) return;
    this.isClosed = true;
    clearTimeout(this.connectTimer);
    this.connectReject?.(error);
    this.connectReject = null;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.resolveClosed();
  }

  send(method, params = {}) {
    if (!this.socket || this.isClosed) {
      return Promise.reject(new Error("Inspector connection is closed"));
    }
    const id = this.nextId++;
    const request = { id, method, params };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.close(Object.assign(new Error(`Inspector request timed out: ${method}`), { code: "cdp-timeout" }));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.socket.send(JSON.stringify(request));
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    return result?.result?.value;
  }

  close(error = new Error("Inspector WebSocket closed")) {
    this.finish(error);
    try {
      this.socket?.close();
    } catch {}
  }
}

export function isOfficialSignature(verifyStatus, details) {
  return (
    verifyStatus === 0 &&
    /^Identifier=com\.openai\.codex$/m.test(details) &&
    /^TeamIdentifier=2DC432GLL2$/m.test(details)
  );
}

export async function verifyOfficialApp() {
  const verify = spawnSync(
    "/usr/bin/codesign",
    ["--verify", "--deep", "--strict", APP_BUNDLE],
    { encoding: "utf8" },
  );
  const details = spawnSync(
    "/usr/bin/codesign",
    ["-dv", "--verbose=4", APP_BUNDLE],
    { encoding: "utf8" },
  );
  if (!isOfficialSignature(verify.status, details.stderr)) {
    throw new Error("ChatGPT.app is not the expected OpenAI-signed application");
  }
}

export async function processList() {
  const { stdout } = await execFile("/bin/ps", ["-axo", "pid=,command="]);
  return stdout;
}

export const FULL_WIDTH_CSS = `
:root[data-codex-window-type="electron"] body {
  --codex-summary-panel-reserve: 0px !important;
  --thread-content-max-width: 90% !important;
  --composer-adjacent-max-width: 90% !important;
}

/* Dot's activity redesign uses a solid hover color for incoming messages.
   Restore the theme's translucent fill only on ordinary text replies. */
:root[data-codex-window-type="electron"] .messaging-root.messaging-embedded[data-activity-redesign]
  .message-list .message-row:not(.self, .assistant) .message-bubble:has(> .message-text:not(.big-emoji)) {
  background-color: var(--color-background-dot-message, var(--codex-row-hover));
}

/* Limit prose without narrowing the transcript or its wide blocks. */
:root[data-codex-window-type="electron"] :is(
  .thread-scroll-container :is([data-markdown-text-style="assistant-message"], [data-markdown-text-tone="user-message"]),
  .messaging-root .message-text:not(.big-emoji)
) :is(p, li):not(:where(table *, pre *, [data-diff-view] *)),
:root[data-codex-window-type="electron"] .messaging-root .message-text:not(.big-emoji)
  [data-fitted-message-text]:not([data-markdown-text-style]) {
  /* Avoid narrowing wide blocks or passing prose line spacing into code inside a list. */
  &:not(:has(div, pre, table, figure, img, video, canvas, iframe, details, [data-diff-view], diffs-container)) {
    line-height: var(--codex-reading-leading, 1.8);
    max-inline-size: min(100%, var(--codex-reading-width, 48em));
  }
}

/* Share one measure across New Chat, the transcript and the visible thread
   input. Its padded footer can be inside or beside the scroller. */
:root[data-codex-window-type="electron"] :is(
  [class~="group/home-composer-layout"],
  .thread-scroll-container [data-turn-transcript],
  :is(
    .thread-scroll-container:has([data-turn-transcript]) [data-thread-scroll-footer],
    .thread-scroll-container:has([data-turn-transcript]) ~ [data-thread-scroll-footer]
  ) [data-codex-composer-root][data-composer-placement="thread"]
) {
  --codex-reading-font: max(18px, var(--codex-chat-font-size, 1rem));
  --codex-reading-width: calc(59.6 * var(--codex-reading-font));

  &[data-codex-composer-root] {
    inline-size: 100%;
    max-inline-size: var(--codex-reading-width);
    margin-inline: auto;
  }
}

/* New Chat has separate padded rows for suggestions and the input. Set their
   shared native limit so their inner edges match prose, even at narrow widths. */
:root[data-codex-window-type="electron"] [class~="group/home-composer-layout"]:has([data-composer-placement="home"]) {
  --thread-content-responsive-max-width: min(
    var(--thread-content-max-width),
    var(--codex-reading-width) + 2 * var(--padding-toolbar, 1rem)
  );
}

/* Center whole Codex rows so tool cards, replies, and prompts share one column.
   Mixed replies keep their wide blocks; center their ordinary Markdown separately. */
:root[data-codex-window-type="electron"] .thread-scroll-container [data-turn-transcript] {
  --codex-reading-leading: 1.65;

  /* Preserve the app's heading hierarchy and the native metrics of embedded tools. */
  & :is([data-markdown-text-style="assistant-message"], [data-markdown-text-tone="user-message"]) {
    & :is(p, li):not(:where(table *, pre *, [data-diff-view] *)):not(:has(
      pre, table, [data-code-block], [data-diff-view], diffs-container, [data-inline-file-diff-review-viewport]
    )) {
      font-size: var(--codex-reading-font);
    }

    & > :is(h1, h2, h3, h4, h5, h6) {
      --markdown-font-size: var(--codex-reading-font);
    }
  }

  /* Plain and quoted prompts also have their own text-size and line-count wrappers. */
  & [data-user-message-bubble], & [data-user-message-bubble] div.text-size-chat {
    font-size: var(--codex-reading-font);
    line-height: var(--codex-reading-leading);
  }

  & :is(
    [data-transcript-key], [data-turn-section], [data-turn-summary-slot],
    [data-final-response] > .turn-action-controls,
    [data-final-response] > .mt-3 > .flex.flex-col > :is(div, button, a):not(
      [data-inline-file-diff-review-viewport], [data-diff-view], [data-code-block], [data-markdown-table]
    ),
    [data-markdown-text-style="assistant-message"] > :is(p, ul, ol, blockquote, hr, h1, h2, h3, h4, h5, h6)
  ):not(:has(
    pre, table, [data-code-block], [data-code-block-source], [data-markdown-table],
    [data-diff-view], diffs-container, [data-inline-file-diff-review-viewport]
  )) {
    inline-size: 100%;
    max-inline-size: min(100%, var(--codex-reading-width));
    margin-inline: auto;
  }

  & [data-user-message-bubble] {
    --user-chat-width: 84%;
  }

  /* In mixed replies the card frame can be wider than its rows. Respect
     tighter app limits (e.g. sign-in cards) and leave other surfaces alone. */
  & [class*="--resource-card-max-width"] {
    max-inline-size: min(100%, var(--codex-reading-width), var(--resource-card-max-width, 100%));
    margin-inline: auto;
  }
}

/* Keep short tables aligned with prose. Let wider tables grow to their
   intrinsic width, then leave any overflow to the app's table scroller. */
:root[data-codex-window-type="electron"] [data-markdown-table="true"] {
  --thread-content-max-width: 100% !important;
  --markdown-table-gutter: 0px !important;
  --markdown-table-panel-gutter: 0px !important;
  width: fit-content !important;
  min-width: min(100%, var(--codex-reading-width, 48em)) !important;
  max-width: 100% !important;
  margin-inline: auto !important;
  transform: none !important;
}

:root[data-codex-window-type="electron"]
  [data-markdown-table="true"] div:has(> table) {
  width: 100% !important;
  min-width: 100% !important;
}

:root[data-codex-window-type="electron"]
  [data-markdown-table="true"] table {
  width: 100% !important;
  min-width: 100% !important;
}

:root[data-codex-window-type="electron"] header:has(
    [data-testid="app-shell-header-context-menu-surface"]
  ) {
  background-color: var(--color-token-main-surface-primary) !important;
}

/* In split view the summary is a portal anchored to the chat, not a
   sibling of it. Keep it above the scrolling viewport so a narrow pane
   never has to share its width with a 300px card. */
:root[data-codex-window-type="electron"] body:has(
  [data-slot="popover-content"][data-state="open"]:not([inert]) [data-pip-obstacle="thread-summary-panel-popover"]
):has([data-thread-summary-panel-toggle][aria-pressed="true"]:not([data-orbit-profile-trigger], [data-app-shell-active-page="false"] *)) {
  --codex-summary-height: min(224px, 24vh / var(--codex-window-zoom, 1));

  & [data-app-shell-page-surface]:has(
    [data-thread-summary-panel-toggle][aria-pressed="true"]:not([data-orbit-profile-trigger], [data-app-shell-active-page="false"] *)
  ) [data-app-shell-main-pane] [data-request-input-activity-root]:not([data-app-shell-active-page="false"] *) {
    box-sizing: border-box;
    --thread-scroll-edge: calc(var(--app-shell-header-height, var(--height-toolbar, 40px)) + var(--codex-summary-height) + 16px);
    padding-block-start: var(--thread-scroll-edge);
  }

  & [data-slot="popover-content"][data-state="open"] [data-pip-obstacle="thread-summary-panel-popover"] {
    /* Radix measures the whole chat anchor in zoomed pixels. */
    inline-size: calc(var(--radix-popover-trigger-width, 316px) / var(--codex-window-zoom, 1) - 16px) !important;
    max-block-size: var(--codex-summary-height);
    overflow-y: auto;
    overscroll-behavior: contain;
  }
}

/* Reserve the inline panel once, on the transcript and footer of its own chat. */
:root[data-codex-window-type="electron"] :is(
  [data-request-input-activity-root]:has(~ * [data-pip-obstacle="thread-summary-panel"]),
  /* ChatGPT wraps the thread, but its floating Outputs/Sources panel sits beside the wrapper. */
  .contents:has(~ .absolute [data-pip-obstacle="thread-summary-panel"]) > [data-request-input-activity-root],
  /* Earlier builds place the summary outside the thread layout. */
  body:not(:has([data-request-input-activity-root])):has(
    [data-pip-obstacle="thread-summary-panel"],
    [data-slot="popover-content"][data-state="open"] [data-slot^="thread-summary-panel-"]
  )
) .thread-scroll-container > div {
  --codex-summary-panel-reserve: 316px !important;
  --thread-wide-block-inline-shift: 0px !important;
  box-sizing: border-box !important;
  padding-inline-start: 0 !important;
  padding-inline-end: var(--codex-summary-panel-reserve) !important;
  translate: none !important;
  transform: none !important;
}

:root[data-codex-window-type="electron"]
  [data-testid="app-shell-header-context-menu-surface"]
  [class*="max-w-[320px]"] {
  max-width: none !important;
}`;
