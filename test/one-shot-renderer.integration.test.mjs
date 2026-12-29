import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, open } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { InspectorConnection } from "../src/codex-full-width.mjs";

import { cleanupFixture } from "./helpers/chrome-fixture.mjs";
import { CHROME_PATH as chromePath, ASAR_PATH as asarPath, requireMacOS, requirePaths } from "./helpers/prerequisites.mjs";

requireMacOS("npm run test:integration");
requirePaths("npm run test:integration", [chromePath, asarPath]);

function waitForDevTools(browser) {
  return new Promise((resolve, reject) => {
    let stderr = "";
    const timer = setTimeout(() => finish(new Error(
      `Isolated Chrome did not advertise DevTools. stderr: ${stderr}`,
    )), 5000);
    const finish = (error, endpoint) => {
      clearTimeout(timer);
      browser.stderr.off("data", onData);
      browser.off("exit", onExit);
      browser.off("error", finish);
      if (error) reject(error);
      else resolve(endpoint);
    };
    const onData = (chunk) => {
      stderr += chunk.toString();
      const endpoint = stderr.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[A-Za-z0-9-]+)/)?.[1];
      if (endpoint) finish(null, endpoint);
    };
    const onExit = (code, signal) => finish(new Error(
      `Isolated Chrome exited before DevTools (status ${code}, signal ${signal}). stderr: ${stderr}`,
    ));
    browser.stderr.on("data", onData);
    browser.once("exit", onExit);
    browser.once("error", finish);
  });
}

function nextCdpEvent(connection, method) {
  return new Promise((resolve, reject) => {
    const socket = connection.socket;
    const finish = (error, params) => {
      clearTimeout(timer);
      socket.removeEventListener("message", onMessage);
      socket.removeEventListener("close", onClose);
      if (error) reject(error);
      else resolve(params);
    };
    const onMessage = (event) => {
      const message = JSON.parse(String(event.data));
      if (message.method === method) finish(null, message.params);
    };
    const onClose = () => finish(new Error(`Renderer disconnected before ${method}`));
    const timer = setTimeout(() => finish(new Error(`Renderer never emitted ${method}`)), 5000);
    socket.addEventListener("message", onMessage);
    socket.addEventListener("close", onClose);
  });
}

// Read the header and individual CSS chunks, never the whole archive.
async function installedStylesheet() {
  const archive = await open(path.join(path.dirname(asarPath), "webview.asar"), "r").catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return open(asarPath, "r"); // Older releases embedded the webview in app.asar.
  });
  try {
    const prefix = Buffer.alloc(16);
    await archive.read(prefix, 0, prefix.length, 0);
    const headerLength = prefix.readUInt32LE(12);
    assert.ok(headerLength > 0 && headerLength < 16 * 1024 * 1024);
    const header = Buffer.alloc(headerLength);
    await archive.read(header, 0, header.length, 16);
    const files = JSON.parse(header.toString()).files.webview.files.assets.files;
    const candidates = [
      ...Object.entries(files).filter(([name]) => /^app-shared-.*\.css$/.test(name)),
      ...Object.entries(files.async?.files ?? {}).filter(([name]) => name.endsWith(".css"))
        .sort(([, a], [, b]) => b.size - a.size).map(([name, entry]) => [`async/${name}`, entry]),
    ];
    for (const [name, entry] of candidates) {
      if (entry.unpacked || entry.size >= 8 * 1024 * 1024) continue;
      const css = Buffer.alloc(entry.size);
      await archive.read(css, 0, css.length, 8 + prefix.readUInt32LE(4) + Number(entry.offset));
      if (["--thread-content-responsive-max-width:", "--thread-body-max-width:", "--composer-adjacent-max-width:"].every((token) => css.includes(token))) return { name, css };
    }
    assert.fail("The installed webview must expose its native thread-layout stylesheet");
  } finally {
    await archive.close();
  }
}

// Native default transcript and footer classes from the installed
// app's app-initial and thread-scroll-layout bundles (26.1007.30912).
// Electron leaves expanded/compact variables undefined: preserve `inherit`.
const contentClasses = "[--thread-content-max-width:var(--thread-content-responsive-max-width,inherit)] [--thread-body-max-width:calc(var(--thread-content-max-width)+var(--thread-body-inline-padding,0px)*2)] mx-auto w-full max-w-(--thread-body-max-width) px-[var(--thread-body-inline-padding,var(--padding-toolbar))]";
const sampleText = "We set the sketches beside the window so that everyone could read the notes in the morning light. The longer examples needed more room, but the words were easier to follow when each line ended within sight. ".repeat(3).trim();
const resourceCard = (id) => `
  <div class="mt-3">
    <div id="${id}" class="flex flex-col max-w-[min(100%,var(--resource-card-max-width,100%))]">
      <div id="${id}-title">Shared document</div>
      <button id="${id}-action">Open document</button>
    </div>
  </div>`;
const fixture = `<!doctype html><html data-codex-window-type="electron"><head>
<link rel="stylesheet" href="/native.css"><style>
  #shell { width:1440px; margin:0 auto; container:app-shell-main-content / inline-size; --codex-chat-font-size:16px; }
  #prose, #composer { width:100%; }
  /* The native Markdown table styles live in a separate lazy-loaded chunk. */
  [data-markdown-table] { width:fit-content; min-width:100%; }
  [data-horizontal-scroll] { display:flex; overflow-x:auto; }
  [data-horizontal-scroll] > div, [data-horizontal-scroll] table { width:fit-content; min-width:100%; flex-shrink:0; }
  [data-wide-block][data-scrollable] {
    --markdown-table-gutter:24px; --markdown-table-panel-gutter:12px;
    box-sizing:content-box; width:100%; margin-inline:calc(-1 * var(--markdown-table-panel-gutter));
    padding-inline:var(--markdown-table-panel-gutter);
  }
  [data-wide-block][data-scrollable] > [data-horizontal-scroll] {
    margin-inline:inherit; margin-left:calc(-1 * var(--markdown-table-gutter)); padding-left:var(--markdown-table-gutter);
  }
  #summary { position:absolute; top:0; right:0; width:300px; height:200px; }
  .thread-scroll-container { position:relative; }
</style></head><body><main id="shell"></main>
<template id="new-chat-fixture">
  <div style="container:home-main-content / inline-size">
    <div class="group/home-composer-layout">
      <div class="${contentClasses}"><div id="home-suggestions"><section class="group/home-suggestions">Suggestion</section></div></div>
      <div><div class="${contentClasses}">
        <div data-home-feed-composer class="contents">
          <div data-codex-composer-root data-composer-placement="home" class="min-w-0 w-full">
            <div id="home-project">Choose project</div>
            <div id="home-input" data-composer-surface-variant>Draft</div>
          </div>
        </div>
      </div></div>
    </div>
  </div>
</template>
<script>
window.render = () => document.querySelector('#shell').innerHTML = \`
<div data-app-shell-main-content-top-fade class="relative flex min-h-0 flex-1 [--thread-content-responsive-max-width:var(--thread-content-expanded-max-width,inherit)] @max-thread-expanded/app-shell-main-content:[--thread-content-responsive-max-width:var(--thread-content-compact-max-width,inherit)]">
  <div class="thread-scroll-container w-full">
    <div id="transcript" data-thread-user-message-navigation-content="true" class="relative flex flex-1 shrink-0 flex-col ${contentClasses}">
      <div data-turn-transcript>
        <div data-open><div data-transcript-key>
          <div class="flex flex-col items-end">
            <div data-user-message-bubble id="prompt" style="width:100%;max-width:var(--user-chat-width,70%)">
              <div data-markdown-text-tone="user-message"><p id="user-prose">${sampleText}</p></div>
            </div>
            <div data-user-message-bubble id="short-prompt">Yes</div>
          </div>
        </div></div>
        <div data-open><div data-turn-summary-slot data-turn-section id="summary-row">Worked for a minute</div></div>
        <div data-turn-activity-window data-open><div data-history-section data-open>
          <div data-transcript-key><div id="activity" class="w-full">Ran commands</div></div>
          <div data-transcript-key><div data-markdown-text-style="assistant-message"><p id="reply">Short reply</p></div></div>
        </div></div>
        <div data-open><div data-transcript-key data-turn-response><div data-final-response class="flex flex-col">
          <div id="message-body" data-markdown-text-style="assistant-message">
            <h2 id="heading" style="font-size:22px">Details</h2>
            <p id="prose">${sampleText}</p>
            <ul id="list"><li id="list-text">${sampleText}</li></ul>
            <pre id="code"><code>const columns = records.map(record => record.id);</code></pre>
            <ul><li id="mixed-item"><p id="list-intro">An example inside a list:</p><pre id="list-code"><code>return columns;</code></pre></li></ul>
          </div>
          <div id="table-block" data-markdown-table="true" data-wide-block class="[--thread-content-max-width:48rem] max-w-(--thread-content-max-width) mx-auto w-full">
            <div id="table-scroller" data-horizontal-scroll="true">
              <div id="table-wrapper"><table id="table"><tbody><tr><td><p id="cell-text">First</p></td><td>Second</td></tr></tbody></table></div>
            </div>
          </div>
          ${resourceCard("resource-card")}
          <div style="--resource-card-max-width:320px">${resourceCard("compact-card")}</div>
          <div class="mt-3"><div class="flex w-full flex-col gap-3">
            <div id="card">Browser result after a table</div>
            <div><diffs-container id="review" style="display:block">Review</diffs-container></div>
          </div></div>
          <div class="turn-action-controls flex" id="actions">Copy response</div>
        </div></div></div>
        <div data-open><div data-transcript-key><div data-inline-file-diff-review-viewport id="file-diff">Changes</div></div></div>
      </div>
    </div>
  </div>
  <div data-thread-scroll-footer="true" class="absolute inset-x-0 bottom-0"><div id="footer" data-pip-obstacle="thread-footer" class="relative z-10 flex flex-col ${contentClasses}"><div id="composer" data-codex-composer-root data-composer-placement="thread">Composer</div></div></div>
</div>
<aside data-final-response>${resourceCard("detached-card")}</aside>\`;
window.render();
window.measure = () => {
  const measureElement = el => {
    const {width, right, x} = el.getBoundingClientRect();
    const {fontSize, lineHeight} = getComputedStyle(el);
    return [el.id, {width, right, x, fontSize, lineHeight}];
  };
  const style = getComputedStyle(document.getElementById('transcript'));
  return {
    ...Object.fromEntries([...document.querySelectorAll('#shell, #shell [id]')].map(measureElement)),
    paddingStart:parseFloat(style.paddingInlineStart),
    paddingEnd:parseFloat(style.paddingInlineEnd),
    styles:document.querySelectorAll('#local-codex-full-width-style-v1').length,
  };
};
// Count characters on rendered lines, excluding the partial last line.
window.fullLineLengths = id => {
  const text = document.getElementById(id).firstChild;
  const range = document.createRange();
  const lines = [];
  let top;
  for (let i = 0; i < text.length; i++) {
    range.setStart(text, i);
    range.setEnd(text, i + 1);
    const y = range.getBoundingClientRect().top;
    if (y !== top) { lines.push(0); top = y; }
    lines[lines.length - 1]++;
  }
  return lines.slice(0, -1);
};
</script></body></html>`;

test("one-shot injection widens native renderer geometry and survives SPA changes but not reload", { timeout: 30000 }, async (t) => {
  const { css, name } = await installedStylesheet();
  const profile = await mkdtemp(path.join(tmpdir(), "codex-width-test-"));
  const server = createServer((request, response) => {
    response.setHeader("content-type", request.url === "/native.css" ? "text/css" : "text/html");
    response.end(request.url === "/native.css" ? css : fixture);
  });
  let browser, browserExited, renderer;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const fixtureUrl = `http://127.0.0.1:${server.address().port}/`;
    browser = spawn(chromePath, ["--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--disable-extensions", "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--window-size=1440,1000", "about:blank"], { detached: true, stdio: ["ignore", "ignore", "pipe"] });
    browserExited = once(browser, "exit");
    const browserEndpoint = await waitForDevTools(browser);
    const port = Number(new URL(browserEndpoint).port);
    const browserConnection = new InspectorConnection(browserEndpoint, globalThis.WebSocket, { timeoutMs: 5000 });
    let targetId;
    try {
      await browserConnection.connect();
      ({ targetId } = await browserConnection.send("Target.createTarget", { url: "about:blank" }));
    } finally { browserConnection.close(); }
    const target = { type: "page", url: fixtureUrl, webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/${targetId}` };
    renderer = new InspectorConnection(target.webSocketDebuggerUrl, globalThis.WebSocket, { timeoutMs: 5000 });
    await renderer.connect();
    await renderer.send("Page.enable");
    // Register before navigating: a discoverable target is not evidence that
    // its document, script or native stylesheet has finished loading.
    const loaded = nextCdpEvent(renderer, "Page.loadEventFired");
    await Promise.all([loaded, renderer.send("Page.navigate", { url: fixtureUrl })]);
    const evaluate = (expression) => renderer.evaluate(expression);
    const readiness = await evaluate(`({
      state: document.readyState,
      measure: typeof window.measure,
      nativeRules: document.styleSheets[0]?.cssRules.length ?? 0,
    })`);
    assert.equal(readiness.state, "complete", "The fixture document must finish loading");
    assert.equal(readiness.measure, "function", "Fixture measurement must exist before measuring");
    assert.ok(readiness.nativeRules > 0, "The installed native stylesheet must have loaded before measuring");
    const before = await evaluate("measure()");
    assert.equal(before.shell.width, 1440);
    assert.equal(before.transcript.width, 768, "Native electron 48rem transcript cap must apply");
    assert.equal(before.footer.width, 768, "Native footer must exercise the same descendant variable chain");
    // Run the real injector in its own process: an accidentally retained CDP
    // socket or reload registration causes a timeout or a command assertion.
    const childSource = `
      import { injectRendererViaCdp } from ${JSON.stringify(new URL("../src/cdp-launcher.mjs", import.meta.url).href)};
      import { InspectorConnection, FULL_WIDTH_CSS } from ${JSON.stringify(new URL("../src/codex-full-width.mjs", import.meta.url).href)};
      const methods=[]; let connection;
      class TracedConnection extends InspectorConnection { send(method,params) { methods.push(method); return super.send(method,params); } }
      const probe=await injectRendererViaCdp(${port},FULL_WIDTH_CSS,{ getTargets:async()=>[${JSON.stringify({ ...target, url: "app://-/index.html" })}], createConnection:url=>(connection=new TracedConnection(url)), maxAttempts:10 });
      console.log(JSON.stringify({probe,methods,closed:connection.isClosed,pending:connection.pending.size}));`;
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", childSource], { timeout: 5000 });
    const child = JSON.parse(stdout);
    assert.equal(child.probe.ok, true);
    assert.ok(child.methods.length >= 2 && child.methods.every((method) => method === "Runtime.evaluate"));
    assert.equal(child.closed, true);
    assert.equal(child.pending, 0);
    const assertComposer = ({ composer, prose }) => {
      assert.ok(Math.abs(composer.x - prose.x) < 1, "Composer must start at the reading column's left edge");
      assert.ok(Math.abs(composer.right - prose.right) < 1, "Composer must end at the reading column's right edge");
    };
    const assertResourceCard = (sample) => {
      const card = sample["resource-card"];
      for (const edge of ["x", "right"]) {
        assert.ok(Math.abs(card[edge] - sample.prose[edge]) < 1,
          `Resource card ${edge} (${card[edge]}) must match prose (${sample.prose[edge]})`);
      }
      for (const id of ["resource-card-title", "resource-card-action"]) {
        const row = sample[id];
        assert.ok(row.width > 0 && row.x >= card.x && row.right <= card.right, id + " must stay inside the card");
      }
    };
    const assertColumns = (sample) => {
      const body = sample["message-body"];
      // 59.6em at 18px = 1072.8 CSS px. Chrome rounds fractional layout units.
      const width = Math.min(1072.8, body.width);
      for (const id of [
        "reply", "summary-row", "activity", "heading", "prose", "list", "card", "actions",
        "table-block", "table-scroller", "table-wrapper", "table",
      ]) {
        const box = sample[id];
        assert.ok(Math.abs(box.width - width) < 0.5, id + " must fit the reading column");
        assert.ok(Math.abs((box.x - body.x) - (body.right - box.right)) < 1, id + " must be centered");
      }
      assert.ok(Math.abs(sample["list-text"].width - width) < 0.5, "Ordinary list text must fit the reading column");
      const intro = sample["list-intro"], item = sample["mixed-item"];
      assert.ok(Math.abs(intro.width - width) < 0.5, "A list paragraph must stay readable even when it precedes a wide block");
      assert.ok(intro.x >= item.x && intro.right <= item.right, "The paragraph must remain inside its list item");
      for (const id of ["prompt", "short-prompt"]) {
        assert.ok(Math.abs(sample[id].right - sample.prose.right) < 1, id + " must end at the reading column edge");
      }
      assert.ok(Math.abs(sample.prompt.width - width * 0.84) < 1, "Long prompts must use 84% of the column");
      assert.ok(sample["short-prompt"].width < sample.prompt.width, "Short prompts must stay compact");
      for (const id of ["code", "list-code", "review", "file-diff"]) {
        assert.ok(Math.abs(sample[id].width - body.width) < 1, id + " must fill the inner transcript");
      }
    };
    const assertWide = (sample) => {
      assert.equal(sample.styles, 1);
      assert.equal(sample.transcript.width, 1296, "Transcript must use 90% of its 1440px region");
      assert.equal(sample.footer.width, 1296, "The outer footer must keep the wider 90% layout");
      const innerWidth = 1296 - sample.paddingStart - sample.paddingEnd;
      assert.equal(sample["message-body"].width, innerWidth);
    };
    const after = await evaluate("measure()");
    assertWide(after);
    await t.test("mixed turns center activity, text and cards without constraining wide blocks", () => assertColumns(after));
    await t.test("a shared resource card aligns its outer edges with prose and a simple table in a mixed reply", () => {
      assertResourceCard(after);
      assert.ok(Math.abs(after["resource-card"].x - after.table.x) < 1);
      assert.ok(Math.abs(after["resource-card"].right - after.table.right) < 1);
      assert.equal(after["compact-card"].width, 320, "A resource's smaller native limit must win");
      assert.deepEqual(after["detached-card"], before["detached-card"], "Cards outside the thread must retain native geometry");
    });
    await t.test("composer shares the reading column edges in a roomy transcript", () => assertComposer(after));
    await t.test("Codex uses 18px text and wraps complete lines at about 125 characters", async () => {
      for (const id of ["prose", "list-text", "user-prose", "short-prompt", "list-intro", "reply"]) {
        const { fontSize, lineHeight } = after[id];
        assert.equal(fontSize, "18px", id + " must use the Codex chat font size");
        assert.ok(Math.abs(parseFloat(lineHeight) / 18 - 1.65) < 0.001, id + " must use 1.65 line spacing");
        if (id === "prose" || id === "list-text") {
          const lengths = await evaluate(`fullLineLengths(${JSON.stringify(id)})`);
          assert.ok(lengths.length >= 3, id + " must actually wrap");
          const mean = lengths.reduce((sum, n) => sum + n, 0) / lengths.length;
          assert.ok(mean >= 115 && mean <= 135, `${id}: expected roughly 125 characters per line; observed ${lengths}`);
          t.diagnostic(`${id}: ${lengths.join(", ")} characters on complete lines`);
        }
      }
      for (const id of ["heading", "code", "list-code", "cell-text", "review", "composer"]) {
        assert.equal(after[id].fontSize, before[id].fontSize, id + " must retain its native font size");
        assert.equal(after[id].lineHeight, before[id].lineHeight, id + " must retain its native line spacing");
      }
    });
    await t.test("larger chat text scales the reading column and composer together", async () => {
      const larger = await evaluate(`(() => {
        const shell = document.getElementById('shell');
        shell.style.setProperty('--codex-chat-font-size', '20px');
        const sample = measure();
        shell.style.removeProperty('--codex-chat-font-size');
        return sample;
      })()`);
      assert.equal(larger.prose.fontSize, "20px");
      assert.equal(larger.prose.lineHeight, "33px");
      assert.equal(Math.round(larger.prose.width), 1192);
      assertComposer(larger);
    });
    await t.test("110% zoom scales the reading column without changing its measure", async () => {
      const zoomed = await evaluate(`(() => {
        const shell = document.getElementById('shell');
        shell.style.zoom = '110%';
        const sample = measure();
        shell.style.zoom = '';
        return sample;
      })()`);
      assert.equal(Math.round(zoomed.prose.width), 1180);
      assert.equal(zoomed.table.width, zoomed.prose.width);
      assertComposer(zoomed);
    });
    await t.test("only incoming Dot text bubbles follow the theme in the redesigned chat", async () => {
      const samples = await evaluate(`(() => {
        const root = document.createElement('div');
        root.className = 'messaging-root messaging-embedded';
        root.style.cssText = '--codex-row-hover:#242424;--color-background-dot-message:light-dark(rgb(18 52 86 / 5%), rgb(171 205 239 / 8%))';
        root.innerHTML = '<style>.message-list .message-bubble { background:var(--codex-row-hover) }</style>' +
          '<div class="message-list">' +
          '<div class="message-row"><div class="message-bubble"><span class="message-text">Reply</span></div></div>' +
          '<div class="message-row self"><div class="message-bubble"><span class="message-text">Prompt</span></div></div>' +
          '<div class="message-row assistant"><div class="message-bubble"><span class="message-text">Other</span></div></div>' +
          '<div class="message-row"><div class="message-bubble"><span class="message-text big-emoji">🌱</span></div></div>' +
          '<div class="message-row"><div class="message-bubble">Attachment</div></div></div>';
        document.body.append(root);
        try {
          const colors = () => Array.from(root.querySelectorAll('.message-bubble'), el => getComputedStyle(el).backgroundColor);
          const original = colors();
          root.setAttribute('data-activity-redesign', '');
          root.style.colorScheme = 'dark';
          const dark = colors();
          root.style.colorScheme = 'light';
          const light = colors();
          root.style.setProperty('--color-background-dot-message', 'initial');
          return { original, dark, light, missing:colors() };
        } finally { root.remove(); }
      })()`);
      assert.deepEqual(samples.original, Array(5).fill("rgb(36, 36, 36)"));
      assert.deepEqual(samples.dark, ["rgba(171, 205, 239, 0.08)", ...samples.original.slice(1)]);
      assert.deepEqual(samples.light, ["rgba(18, 52, 86, 0.05)", ...samples.original.slice(1)]);
      assert.deepEqual(samples.missing, samples.original, "Missing theme colors must fall back to the native bubble");
    });
    await t.test("New Chat input, project picker and suggestions use the same column as thread text", async () => {
      for (const [width, zoom, font] of [[1943, 1.1, 16], [1400, 1, 16], [800, 1.25, 16], [1920, 1, 20]]) {
        const view = await evaluate(`(() => {
          const shell = document.getElementById('shell');
          const saved = shell.style.cssText;
          try {
            shell.style.cssText = 'width:${width}px;zoom:${zoom};--codex-chat-font-size:${font}px';
            const box = el => el.getBoundingClientRect().toJSON();
            const prose = box(document.getElementById('prose'));
            shell.replaceChildren(document.getElementById('new-chat-fixture').content.cloneNode(true));
            const home = Object.fromEntries([...shell.querySelectorAll('[id]')].map(el => [el.id, box(el)]));
            return { prose, home };
          } finally {
            shell.style.cssText = saved;
            render();
          }
        })()`);
        for (const id of ["home-input", "home-project", "home-suggestions"]) {
          for (const edge of ["x", "right"]) {
            assert.ok(Math.abs(view.home[id][edge] - view.prose[edge]) < 1,
              `${id} at ${width}px, zoom ${zoom}: expected ${edge} ${view.prose[edge]}, got ${view.home[id][edge]}`);
          }
        }
      }
    });
    await t.test("dense tables center at intrinsic width, then wrap or scroll within the transcript", async () => {
      const { roomy, constrained, overflow, scrollLeft, transcriptOverflow } = await evaluate(`(() => {
        const shell = document.getElementById('shell');
        const row = document.querySelector('#table tr');
        const scroller = document.getElementById('table-scroller');
        // Four breakable cells with a 1152px intrinsic width, independent of font metrics.
        const word = '<span style="display:inline-block;width:144px">Example</span>';
        row.innerHTML = ('<td>' + word + word + '</td>').repeat(4);
        const roomy = measure();
        shell.style.width = '1200px';
        const constrained = measure();
        row.style.whiteSpace = 'nowrap';
        document.getElementById('table-block').setAttribute('data-scrollable', '');
        const overflow = measure();
        scroller.scrollLeft = 50;
        const transcript = document.getElementById('transcript');
        const result = { roomy, constrained, overflow, scrollLeft: scroller.scrollLeft,
          transcriptOverflow: transcript.scrollWidth - transcript.clientWidth };
        shell.style.width = '';
        return result;
      })()`);
      assert.equal(roomy.table.width, 1152, "A dense table must expand just enough for its content");
      assertResourceCard(roomy);
      assert.ok(roomy.table.width > roomy.prose.width && roomy.table.width < roomy.code.width);
      assert.ok(Math.abs(roomy.table.x - roomy.code.x - (roomy.code.right - roomy.table.right)) < 1);
      assert.equal(constrained.code.width, 1048);
      assert.equal(constrained.table.width, constrained.code.width, "Wrappable content must use all available space");
      assert.equal(overflow["table-block"].width, overflow.code.width);
      assert.equal(overflow["table-scroller"].width, overflow.code.width);
      assert.equal(overflow["table-scroller"].x, overflow.code.x);
      assert.ok(overflow.table.width > overflow["table-scroller"].width);
      assert.equal(scrollLeft, 50, "Unbreakable content must be scrollable within the table");
      assert.equal(transcriptOverflow, 0, "The transcript itself must never scroll horizontally");
    });
    await evaluate("history.pushState({}, '', '/another-chat'); render(); document.body.style.setProperty('--thread-content-max-width','40rem'); document.body.style.setProperty('--composer-adjacent-max-width','40rem'); true");
    const navigated = await evaluate("measure()");
    assertWide(navigated);
    assertColumns(navigated);
    assertComposer(navigated);
    const compact = await evaluate("document.querySelector('#shell').style.width='800px'; measure()");
    assert.equal(compact.transcript.width, 720, "The native compact container branch must also retain 90% width");
    assert.equal(compact.composer.width, 688);
    assert.equal(compact["message-body"].width, 688);
    assertColumns(compact);
    assertResourceCard(compact);
    assertComposer(compact);
    await evaluate("document.querySelector('#shell').style.width=''; true");
    await evaluate("document.querySelector('.thread-scroll-container').insertAdjacentHTML('beforeend','<aside id=summary data-pip-obstacle=thread-summary-panel>Summary</aside>'); true");
    const summary = await evaluate("measure()");
    assertWide(summary);
    assertColumns(summary);
    assertResourceCard(summary);
    assert.equal(summary.paddingEnd, 316);
    assert.ok(summary.table.right <= summary.summary.x, "Table and prose must avoid the native 300px summary obstacle");
    await t.test("only the active chat's inline panel shifts its reading column", async () => {
      // Recent builds shift two outer wrappers; inactive chats can remain mounted.
      const current = await evaluate(`(() => {
        render();
        const scroll = document.querySelector('.thread-scroll-container');
        const root = document.createElement('div');
        root.setAttribute('data-request-input-activity-root', '');
        scroll.before(root);
        root.append(scroll);
        scroll.append(document.querySelector('[data-thread-scroll-footer]'));
        const column = document.createElement('div');
        column.append(document.getElementById('transcript'));
        scroll.prepend(column);
        for (const wrapper of scroll.children) wrapper.style.translate = '-154px';
        root.insertAdjacentHTML('afterend', '<aside class="absolute"><div id="summary" data-pip-obstacle="thread-summary-panel"></div></aside>');
        return measure();
      })()`);
      const center = current.shell.x + (current.shell.width - 316) / 2;
      assert.equal(current.paddingStart, before.paddingStart);
      assert.equal(current.paddingEnd, before.paddingEnd);
      assert.equal(current.composer.width, current.footer.width - before.paddingStart - before.paddingEnd,
        "The panel must leave the footer's native padding intact");
      assertComposer(current);
      for (const id of ["prose", "activity", "table", "composer"]) {
        const box = current[id];
        assert.ok(Math.abs(box.x + box.width / 2 - center) < 1, id + " must not shift twice");
      }
      const closed = await evaluate(`(() => {
        document.getElementById('summary').parentElement.remove();
        for (const el of document.querySelector('.thread-scroll-container').children) el.style.translate = '';
        document.body.insertAdjacentHTML('beforeend', '<section hidden><div data-request-input-activity-root></div><aside><div data-pip-obstacle="thread-summary-panel"></div></aside></section>');
        return measure();
      })()`);
      assert.equal(closed.prose.width, after.prose.width);
      assert.equal(closed.prose.x, after.prose.x);
      assertComposer(closed);
    });
    await t.test("split-view summaries scroll above the chat without narrowing it", async () => {
      // In split view the header toggle belongs to the page, but the floating
      // summary is mounted outside it and anchored to the chat pane.
      await evaluate(`(() => {
        render();
        const shell = document.getElementById('shell');
        shell.setAttribute('data-app-shell-main-pane', '');
        const page = document.createElement('section');
        page.setAttribute('data-app-shell-page-surface', '');
        shell.before(page);
        page.innerHTML = '<header style="position:absolute"><button data-thread-summary-panel-toggle></button></header>';
        page.append(shell);
        const root = shell.firstElementChild;
        root.setAttribute('data-request-input-activity-root', '');
        root.style.cssText = 'height:640px;padding-top:var(--thread-scroll-edge)';
        const scroll = root.querySelector('.thread-scroll-container');
        scroll.style.cssText = 'height:100%;overflow:auto;padding-top:calc(72px - var(--thread-scroll-edge))';
        document.body.insertAdjacentHTML('beforeend', '<div id="portal" data-slot="popover-content"><div style="width:300px"><div style="height:464px"></div></div></div>');
        return true;
      })()`);
      const layout = (width, zoom, mode) => evaluate(`(() => {
        const shell = document.getElementById('shell');
        shell.style.cssText = 'width:${width}px;zoom:${zoom};--app-shell-header-height:40px;--thread-scroll-edge:20px';
        document.body.style.setProperty('--codex-window-zoom', '${zoom}');
        const button = document.querySelector('header button');
        button.setAttribute('aria-pressed', '${mode !== "other-page"}');
        button.parentElement.dataset.appShellActivePage = '${mode !== "inactive"}';
        button.toggleAttribute('data-orbit-profile-trigger', ${mode === "dot"});
        const portal = document.getElementById('portal');
        portal.dataset.state = '${mode === "closed" ? "closed" : "open"}';
        portal.inert = ${mode === "inert"};
        const pane = shell.getBoundingClientRect();
        portal.style.cssText = 'position:fixed;zoom:${zoom};top:48px;right:' + ((innerWidth - pane.right) / ${zoom} + 8)
          + 'px;--radix-popover-trigger-width:' + pane.width + 'px';
        const panel = portal.firstElementChild;
        panel.dataset.pipObstacle = '${mode === "menu" ? "unrelated" : "thread-summary-panel-popover"}';
        const chat = shell.querySelector('.thread-scroll-container');
        chat.scrollTop = 105;
        panel.scrollTop = 60;
        const box = el => el.getBoundingClientRect().toJSON();
        return { pane:box(shell), panel:box(panel), chat:box(chat), panelScroll:panel.scrollTop,
          panelOverflow:getComputedStyle(panel).overflowY,
          chatScroll:chat.scrollTop, padding:parseFloat(getComputedStyle(chat).paddingTop),
          composer:box(document.getElementById('composer')), prose:box(document.getElementById('prose')) };
      })()`);
      for (const [width, zoom] of [[610, 1], [440, 1.25], [320, 1], [610, 1.1]]) {
        const before = await layout(width, zoom, "closed");
        const view = await layout(width, zoom, "open");
        assert.ok(view.chat.top >= view.panel.bottom,
          `At ${width}px the chat begins at ${view.chat.top}, but the panel ends at ${view.panel.bottom}`);
        assert.ok(Math.abs(view.panel.left - view.pane.left - 8 * zoom) < 1);
        assert.ok(Math.abs(view.pane.right - view.panel.right - 8 * zoom) < 1);
        assert.equal(view.panelOverflow, "auto", "Tall summaries must allow user scrolling");
        assert.ok(view.chatScroll > 100 && view.panelScroll > 50, "Both surfaces must scroll independently");
        assert.ok(view.chat.height > before.chat.height / 2, "Most of the pane remains available for chat");
        assert.equal(view.padding, 0, "Do not count title clearance twice");
        assert.equal(view.composer.bottom, before.composer.bottom);
        assert.equal(view.prose.width, before.prose.width);
        for (const mode of ["closed", "inert", "menu", "other-page", "inactive", "dot"]) {
          assert.deepEqual((await layout(width, zoom, mode)).chat, before.chat, mode);
        }
      }
    });
    const reloadFinished = nextCdpEvent(renderer, "Page.loadEventFired");
    await Promise.all([reloadFinished, renderer.send("Page.reload")]);
    const reloaded = await evaluate("measure()");
    assert.equal(reloaded.styles, 0, "One-shot styling must intentionally disappear on document reload");
    assert.equal(reloaded.transcript.width, 768);
    t.diagnostic(`${name}: transcript ${before.transcript.width}->${after.transcript.width}px; composer ${before.composer.width}->${after.composer.width}px; prose ${after.prose.width}px; table ${after.table.width}px; helper exited and disconnected`);
  } finally {
    renderer?.close();
    await cleanupFixture({ browser, browserExited, server, profile });
  }
});
