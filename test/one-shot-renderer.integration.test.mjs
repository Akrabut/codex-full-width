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
const fixture = `<!doctype html><html data-codex-window-type="electron"><head>
<link rel="stylesheet" href="/native.css"><style>
  #shell { width:1200px; margin:0 auto; container:app-shell-main-content / inline-size; }
  #prose, #composer { width:100%; } #table-scroller { width:100%; overflow-x:auto; }
  #summary { position:absolute; top:0; right:0; width:300px; height:200px; }
  .thread-scroll-container { position:relative; }
</style></head><body><main id="shell"></main><script>
window.render = () => document.querySelector('#shell').innerHTML = \`
<div data-app-shell-main-content-top-fade class="relative flex min-h-0 flex-1 [--thread-content-responsive-max-width:var(--thread-content-expanded-max-width,inherit)] @max-thread-expanded/app-shell-main-content:[--thread-content-responsive-max-width:var(--thread-content-compact-max-width,inherit)]">
  <div class="thread-scroll-container w-full">
    <div id="transcript" data-thread-user-message-navigation-content="true" class="relative flex flex-1 shrink-0 flex-col ${contentClasses}">
      <div data-markdown-text-tone="user-message"><p id="user-prose">Can you explain the table?</p></div>
      <div id="message-body" data-markdown-text-style="assistant-message">
        <p id="prose">${sampleText}</p>
        <ul><li id="list-text">${sampleText}</li></ul>
        <pre id="code"><code>const columns = records.map(record => record.id);</code></pre>
        <ul><li><p id="list-intro">An example inside a list:</p><pre id="list-code"><code>return columns;</code></pre></li></ul>
        <div id="table-scroller"><div id="table-block" data-markdown-table="true" class="[--thread-content-max-width:48rem] max-w-(--thread-content-max-width) mx-auto w-full">
          <div id="table-wrapper" class="w-fit"><table id="table"><tbody><tr><td>First</td><td>Second</td></tr></tbody></table></div>
        </div></div>
      </div>
    </div>
  </div>
  <div data-thread-scroll-footer="true" class="absolute inset-x-0 bottom-0"><div id="footer" data-pip-obstacle="thread-footer" class="relative z-10 flex flex-col ${contentClasses}"><div id="composer" data-codex-composer-root>Composer</div></div></div>
</div>\`;
window.render();
window.measure = () => {
  const rect = id => { const r=document.getElementById(id).getBoundingClientRect(); return {width:r.width,right:r.right,x:r.x}; };
  const style = getComputedStyle(document.getElementById('transcript'));
  return { shell:rect('shell'), transcript:rect('transcript'), message:rect('message-body'), prose:rect('prose'), list:rect('list-text'), footer:rect('footer'), composer:rect('composer'), code:rect('code'), tableBlock:rect('table-block'), tableWrapper:rect('table-wrapper'), table:rect('table'), paddingStart:parseFloat(style.paddingInlineStart), paddingEnd:parseFloat(style.paddingInlineEnd), styles:document.querySelectorAll('#local-codex-full-width-style-v1').length, summary:document.getElementById('summary') ? rect('summary') : null };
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
    assert.equal(before.shell.width, 1200);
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
    const assertWide = (sample) => {
      assert.equal(sample.styles, 1);
      assert.equal(sample.transcript.width, 1080, "Transcript must use 90% of its 1200px region");
      assert.equal(sample.footer.width, 1080, "Composer footer must genuinely widen");
      const innerWidth = 1080 - sample.paddingStart - sample.paddingEnd;
      assert.equal(sample.message.width, innerWidth);
      assert.equal(sample.code.width, innerWidth, "Code must remain as wide as the message body");
      assert.equal(sample.composer.width, 1080 - before.paddingStart - before.paddingEnd);
      for (const rectangle of [sample.tableBlock, sample.tableWrapper, sample.table]) {
        assert.ok(Math.abs(rectangle.width - innerWidth) < 1, "Every table layer must fill the inner transcript region");
      }
    };
    const after = await evaluate("measure()");
    assertWide(after);
    await t.test("ordinary English prose and list items wrap at about 100 characters per line", async () => {
      for (const id of ["prose", "list-text", "user-prose", "list-intro"]) {
        const { width, font, leading } = await evaluate(`(() => {
          const el = document.getElementById(${JSON.stringify(id)}), style = getComputedStyle(el);
          return { width: el.getBoundingClientRect().width, font: parseFloat(style.fontSize), leading: parseFloat(style.lineHeight) };
        })()`);
        assert.equal(width, 48 * font, id + " must be capped at 48em");
        assert.ok(Math.abs(leading / font - 1.8) < 0.001, id + " must use 1.8 line spacing");
        if (id === "prose" || id === "list-text") {
          const lengths = await evaluate(`fullLineLengths(${JSON.stringify(id)})`);
          assert.ok(lengths.length >= 3, id + " must actually wrap");
          const mean = lengths.reduce((sum, n) => sum + n, 0) / lengths.length;
          assert.ok(mean >= 85 && mean <= 115, `${id}: expected roughly 100 characters per line; observed ${lengths}`);
          t.diagnostic(`${id}: ${lengths.join(", ")} characters on complete lines`);
        }
      }
      assert.ok((await evaluate("document.getElementById('list-code').getBoundingClientRect().width")) > 900,
        "Capping list text must not also cap a code block in the same item");
    });
    await t.test("the native translate shift cannot push the transcript under the sidebar", async () => {
      // The app re-centers its narrow column with the individual translate property.
      const { translate, left, shellLeft } = await evaluate(`(() => {
        const column = document.getElementById('transcript');
        column.style.translate = '-150px';
        const out = { translate: getComputedStyle(column).translate, left: column.getBoundingClientRect().left, shellLeft: document.getElementById('shell').getBoundingClientRect().left };
        column.style.translate = '';
        return out;
      })()`);
      assert.equal(translate, "none", "The injected stylesheet must cancel the native translate shift");
      assert.ok(left >= shellLeft, "The transcript must stay inside the conversation area");
    });
    await evaluate("history.pushState({}, '', '/another-chat'); render(); document.body.style.setProperty('--thread-content-max-width','40rem'); document.body.style.setProperty('--composer-adjacent-max-width','40rem'); true");
    assertWide(await evaluate("measure()"));
    const compact = await evaluate("document.querySelector('#shell').style.width='800px'; measure()");
    assert.equal(compact.transcript.width, 720, "The native compact container branch must also retain 90% width");
    assert.equal(compact.composer.width, 688);
    assert.equal(compact.table.width, 688);
    assert.equal(compact.code.width, 688);
    assert.equal(compact.prose.width, compact.message.width, "Prose must shrink with its available width");
    assert.ok(compact.list.width <= compact.message.width && compact.list.width < after.list.width);
    await evaluate("document.querySelector('#shell').style.width='1200px'; true");
    await evaluate("document.querySelector('.thread-scroll-container').insertAdjacentHTML('beforeend','<aside id=summary data-pip-obstacle=thread-summary-panel>Summary</aside>'); true");
    const summary = await evaluate("measure()");
    assertWide(summary);
    assert.equal(summary.paddingEnd, 316);
    assert.ok(summary.table.right <= summary.summary.x, "Table and prose must avoid the native 300px summary obstacle");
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
