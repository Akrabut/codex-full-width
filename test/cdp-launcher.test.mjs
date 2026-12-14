import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  mkdtemp,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

async function loadLauncher() {
  try {
    return await import("../src/cdp-launcher.mjs");
  } catch (error) {
    assert.fail(`CDP launcher is unavailable: ${error.message}`);
  }
}

test("selectRendererTargetUrl chooses only the primary Codex renderer", async () => {
  const { selectRendererTargetUrl } = await loadLauncher();
  const targets = [
    {
      type: "webview",
      url: "https://chatgpt.com/",
      webSocketDebuggerUrl:
        "ws://127.0.0.1:56711/devtools/page/embedded-browser",
    },
    {
      type: "page",
      url: "app://-/index.html?initialRoute=%2Favatar-overlay",
      webSocketDebuggerUrl:
        "ws://127.0.0.1:56711/devtools/page/avatar-overlay",
    },
    {
      type: "page",
      url: "app://-/index.html",
      webSocketDebuggerUrl:
        "ws://127.0.0.1:56711/devtools/page/main-renderer",
    },
  ];

  assert.equal(
    selectRendererTargetUrl(targets, 56711),
    "ws://127.0.0.1:56711/devtools/page/main-renderer",
  );
});

test("selectRendererTargetUrl rejects a renderer outside the discovered loopback port", async () => {
  const { selectRendererTargetUrl } = await loadLauncher();

  assert.throws(
    () =>
      selectRendererTargetUrl(
        [
          {
            type: "page",
            url: "app://-/index.html",
            webSocketDebuggerUrl:
              "ws://example.test:9222/devtools/page/main-renderer",
          },
        ],
        56711,
      ),
    /expected loopback port/,
  );
});

test("selectRendererTargetUrl rejects ambiguous primary renderers", async () => {
  const { selectRendererTargetUrl } = await loadLauncher();
  const primary = {
    type: "page",
    url: "app://-/index.html",
    webSocketDebuggerUrl:
      "ws://127.0.0.1:56711/devtools/page/main-renderer",
  };

  assert.throws(
    () =>
      selectRendererTargetUrl(
        [
          primary,
          {
            ...primary,
            webSocketDebuggerUrl:
              "ws://127.0.0.1:56711/devtools/page/second-renderer",
          },
        ],
        56711,
      ),
    /exactly one primary Codex renderer/,
  );
});

test("selectRendererTargetUrl requires a credential-free DevTools page path", async () => {
  const { selectRendererTargetUrl } = await loadLauncher();

  for (const webSocketDebuggerUrl of [
    "ws://127.0.0.1:56711/devtools/browser/not-a-page",
    "ws://user@127.0.0.1:56711/devtools/page/main-renderer",
    "ws://127.0.0.1:56711/devtools/page/main-renderer?token=unexpected",
  ]) {
    assert.throws(
      () =>
        selectRendererTargetUrl(
          [
            {
              type: "page",
              url: "app://-/index.html",
              webSocketDebuggerUrl,
            },
          ],
          56711,
        ),
      /expected DevTools page endpoint/,
    );
  }
});

test("parseDevToolsActivePort reads Chromium's ephemeral endpoint", async () => {
  const { parseDevToolsActivePort } = await loadLauncher();

  assert.deepEqual(
    parseDevToolsActivePort(
      "56711\n/devtools/browser/191c7794-2723-4525-a93d-eedcbff2f3ef\n",
    ),
    {
      port: 56711,
      browserPath: "/devtools/browser/191c7794-2723-4525-a93d-eedcbff2f3ef",
    },
  );
});

test("parseDevToolsActivePort rejects malformed or non-browser endpoints", async () => {
  const { parseDevToolsActivePort } = await loadLauncher();

  for (const contents of [
    "not-a-port\n/devtools/browser/id\n",
    "80\n/devtools/browser/id\n",
    "56711\nhttps://example.test/devtools/browser/id\n",
    "56711\n/devtools/browser/id\nunexpected\n",
  ]) {
    assert.throws(() => parseDevToolsActivePort(contents), /DevToolsActivePort/);
  }
});

test("launchFullWidth refuses to retrofit a running Codex process", async () => {
  const { launchFullWidth } = await loadLauncher();
  let launchCount = 0;

  await assert.rejects(
    launchFullWidth({
      async processList() {
        return [
          "700 /Applications/ChatGPT.app/Contents/Frameworks/Codex (Renderer)",
          "701 /Applications/ChatGPT.app/Contents/MacOS/ChatGPT --remote-debugging-port=0",
        ].join("\n");
      },
      async launchApp() {
        launchCount += 1;
        return { pid: 800 };
      },
    }),
    (error) => error.code === "app-already-running",
  );
  assert.equal(launchCount, 0);
});

test("buildRendererInjection installs the stylesheet and reports its widths", async () => {
  const { buildRendererInjection } = await loadLauncher();
  const elements = new Map();
  const document = {
    body: {},
    documentElement: { dataset: { codexWindowType: "electron" } },
    head: {
      appendChild(element) {
        elements.set(element.id, element);
      },
    },
    createElement(tagName) {
      assert.equal(tagName, "style");
      return { id: "", textContent: "" };
    },
    getElementById(id) {
      return elements.get(id) ?? null;
    },
  };
  const context = vm.createContext({
    document,
    getComputedStyle() {
      return {
        getPropertyValue(name) {
          if (name === "--thread-content-max-width") return "90%";
          if (name === "--composer-adjacent-max-width") return "90%";
          return "";
        },
      };
    },
  });

  const result = vm.runInContext(
    buildRendererInjection("body { color: red; }"),
    context,
  );

  assert.equal(
    elements.get("local-codex-full-width-style-v1").textContent,
    "body { color: red; }",
  );
  assert.deepEqual({ ...result }, {
    ok: true,
    windowType: "electron",
    threadWidth: "90%",
    composerWidth: "90%",
  });
});

test("buildRendererInjection rolls back a style when its probe fails", async () => {
  const { buildRendererInjection } = await loadLauncher();
  const elements = new Map();
  const document = {
    body: {},
    documentElement: { dataset: { codexWindowType: "electron" } },
    head: {
      appendChild(element) {
        element.remove = () => elements.delete(element.id);
        elements.set(element.id, element);
      },
    },
    createElement() {
      return { id: "", textContent: "" };
    },
    getElementById(id) {
      return elements.get(id) ?? null;
    },
  };
  const context = vm.createContext({
    document,
    getComputedStyle() {
      return {
        getPropertyValue() {
          return "65%";
        },
      };
    },
  });

  const result = vm.runInContext(buildRendererInjection("body {}"), context);

  assert.equal(result.ok, false);
  assert.equal(elements.has("local-codex-full-width-style-v1"), false);
});

test("buildRendererInjection rolls back a style when probing throws", async () => {
  const { buildRendererInjection } = await loadLauncher();
  const elements = new Map();
  const document = {
    body: {},
    documentElement: { dataset: { codexWindowType: "electron" } },
    head: {
      appendChild(element) {
        element.remove = () => elements.delete(element.id);
        elements.set(element.id, element);
      },
    },
    createElement() {
      return { id: "", textContent: "" };
    },
    getElementById(id) {
      return elements.get(id) ?? null;
    },
  };

  assert.throws(
    () =>
      vm.runInContext(
        buildRendererInjection("body {}"),
        vm.createContext({
          document,
          getComputedStyle() {
            throw new Error("probe failed");
          },
        }),
      ),
    /probe failed/,
  );
  assert.equal(elements.has("local-codex-full-width-style-v1"), false);
});

test("injectRendererViaCdp applies the stylesheet and closes its client", async () => {
  const { injectRendererViaCdp } = await loadLauncher();
  let evaluationCount = 0;
  let closeCount = 0;
  const connection = {
    async connect() {},
    async send() {
      return { identifier: "reload-script" };
    },
    async evaluate() {
      evaluationCount += 1;
      if (evaluationCount === 1) {
        return { hasHead: true, hasBody: true, windowType: "electron" };
      }
      return {
        ok: true,
        windowType: "electron",
        threadWidth: "90%",
        composerWidth: "90%",
      };
    },
    close() {
      closeCount += 1;
    },
  };

  const result = await injectRendererViaCdp(56711, "body { color: red; }", {
    async getTargets() {
      return [
        {
          type: "page",
          url: "app://-/index.html",
          webSocketDebuggerUrl:
            "ws://127.0.0.1:56711/devtools/page/main-renderer",
        },
      ];
    },
    createConnection() {
      return connection;
    },
    async sleep() {},
  });

  assert.deepEqual(result, {
    ok: true,
    windowType: "electron",
    threadWidth: "90%",
    composerWidth: "90%",
  });
  assert.equal(closeCount, 1);
});

test("injectRendererViaCdp closes its client when evaluation fails", async () => {
  const { injectRendererViaCdp } = await loadLauncher();
  let closeCount = 0;

  await assert.rejects(
    injectRendererViaCdp(56711, "body {}", {
      async getTargets() {
        return [
          {
            type: "page",
            url: "app://-/index.html",
            webSocketDebuggerUrl:
              "ws://127.0.0.1:56711/devtools/page/main-renderer",
          },
        ];
      },
      createConnection() {
        return {
          async connect() {},
          async evaluate() {
            throw new Error("CDP evaluation failed");
          },
          close() {
            closeCount += 1;
          },
        };
      },
    }),
    /CDP evaluation failed/,
  );
  assert.equal(closeCount, 1);
});

test("failed CDP injection preserves an existing stylesheet", async () => {
  const { injectRendererViaCdp } = await loadLauncher();
  const styleId = "local-codex-full-width-style-v1";
  let element = {
    id: styleId,
    textContent: "prior-css",
    remove() { element = null; },
  };
  const context = vm.createContext({
    document: {
      head: { appendChild(value) { element = value; } },
      body: {},
      documentElement: { dataset: { codexWindowType: "electron" } },
      getElementById(id) { return id === styleId ? element : null; },
    },
    getComputedStyle() {
      return { getPropertyValue: () => "65%" };
    },
  });
  await assert.rejects(injectRendererViaCdp(56711, "body {}", {
    async getTargets() {
      return [{ type: "page", url: "app://-/index.html", webSocketDebuggerUrl: "ws://127.0.0.1:56711/devtools/page/main" }];
    },
    createConnection() {
      return {
        async connect() {},
        async send() { return { identifier: "reload-script" }; },
        async evaluate(source) { return vm.runInContext(source, context); },
        close() {},
      };
    },
  }), /width probe failed/);
  assert.equal(element?.textContent, "prior-css");
});

test("readiness failure leaves an existing stylesheet untouched", async () => {
  const { injectRendererViaCdp } = await loadLauncher();
  let removed = false;
  const context = vm.createContext({
    document: {
      head: null,
      body: {},
      documentElement: { dataset: { codexWindowType: "electron" } },
      getElementById() {
        return { textContent: "prior-css", remove() { removed = true; } };
      },
    },
  });
  await assert.rejects(injectRendererViaCdp(56711, "body {}", {
    maxAttempts: 1,
    async getTargets() {
      return [{ type: "page", url: "app://-/index.html", webSocketDebuggerUrl: "ws://127.0.0.1:56711/devtools/page/main" }];
    },
    createConnection() {
      return {
        async connect() {},
        async send() { throw new Error("must not enable page instrumentation"); },
        async evaluate(source) { return vm.runInContext(source, context); },
        close() {},
      };
    },
  }), /renderer is not ready/);
  assert.equal(removed, false);
});

test("injectRendererViaCdp waits for the renderer target and DOM", async () => {
  const { injectRendererViaCdp } = await loadLauncher();
  let targetChecks = 0;
  let evaluationCount = 0;
  let sleepCount = 0;

  const result = await injectRendererViaCdp(56711, "body {}", {
    async getTargets() {
      targetChecks += 1;
      if (targetChecks === 1) return [];
      return [
        {
          type: "page",
          url: "app://-/index.html",
          webSocketDebuggerUrl:
            "ws://127.0.0.1:56711/devtools/page/main-renderer",
        },
      ];
    },
    createConnection() {
      return {
        async connect() {},
        async send() {
          return { identifier: "reload-script" };
        },
        async evaluate(expression) {
          evaluationCount += 1;
          if (evaluationCount === 1) {
            return vm.runInNewContext(expression, {
              document: {
                head: null,
                body: null,
                documentElement: null,
              },
            });
          }
          if (evaluationCount === 2) {
            return { hasHead: true, hasBody: true, windowType: "electron" };
          }
          return {
            ok: true,
            windowType: "electron",
            threadWidth: "90%",
            composerWidth: "90%",
          };
        },
        close() {},
      };
    },
    async sleep() {
      sleepCount += 1;
    },
  });

  assert.equal(result.ok, true);
  assert.equal(targetChecks, 2);
  assert.equal(sleepCount, 2);
});

test("injectRendererViaCdp retries transient discovery and connection races", async () => {
  const { injectRendererViaCdp } = await loadLauncher();
  let targetChecks = 0;
  let connectionChecks = 0;
  let failedConnectionCloses = 0;
  let sleepCount = 0;

  const result = await injectRendererViaCdp(56711, "body {}", {
    async getTargets() {
      targetChecks += 1;
      if (targetChecks === 1) {
        const error = new Error("target endpoint is starting");
        error.code = "cdp-discovery-pending";
        throw error;
      }
      return [
        {
          type: "page",
          url: "app://-/index.html",
          webSocketDebuggerUrl:
            "ws://127.0.0.1:56711/devtools/page/main-renderer",
        },
      ];
    },
    createConnection() {
      connectionChecks += 1;
      if (connectionChecks === 1) {
        return {
          async connect() {
            throw new Error("target disappeared");
          },
          close() {
            failedConnectionCloses += 1;
          },
        };
      }
      let evaluationCount = 0;
      return {
        async connect() {},
        async send() {
          return { identifier: "reload-script" };
        },
        async evaluate() {
          evaluationCount += 1;
          return evaluationCount === 1
            ? { hasHead: true, hasBody: true, windowType: "electron" }
            : {
                ok: true,
                windowType: "electron",
                threadWidth: "90%",
                composerWidth: "90%",
              };
        },
        close() {},
      };
    },
    async sleep() {
      sleepCount += 1;
    },
  });

  assert.equal(result.ok, true);
  assert.equal(targetChecks, 3);
  assert.equal(connectionChecks, 2);
  assert.equal(failedConnectionCloses, 1);
  assert.equal(sleepCount, 2);
});

test("one-shot injection needs no page instrumentation and leaves its style after disconnect", async () => {
  const { injectRendererViaCdp } = await loadLauncher();
  const styleId = "local-codex-full-width-style-v1";
  let element = null;
  let closeCount = 0;
  const context = vm.createContext({
    document: {
      head: { appendChild(value) { element = value; } },
      body: {},
      documentElement: { dataset: { codexWindowType: "electron" } },
      getElementById(id) { return id === styleId ? element : null; },
      createElement() { return { remove() { element = null; } }; },
    },
    getComputedStyle() {
      return { getPropertyValue: () => "90%" };
    },
  });

  await injectRendererViaCdp(56711, "body { color: red; }", {
    // Even an obsolete caller must not keep the client attached.
    keepAlive: true,
    async getTargets() {
      return [
        {
          type: "page",
          url: "app://-/index.html",
          webSocketDebuggerUrl:
            "ws://127.0.0.1:56711/devtools/page/main-renderer",
        },
      ];
    },
    createConnection() {
      return {
        async connect() {},
        async send() {
          throw new Error("must not enable page instrumentation");
        },
        async evaluate(source) { return vm.runInContext(source, context); },
        close() {
          closeCount += 1;
        },
      };
    },
  });

  assert.equal(element?.textContent, "body { color: red; }");
  assert.equal(closeCount, 1);
});

test("injectRendererViaCdp times out and closes a stuck connection", {
  timeout: 500,
}, async () => {
  const { injectRendererViaCdp } = await loadLauncher();
  let closeCount = 0;

  await assert.rejects(
    injectRendererViaCdp(56711, "body {}", {
      maxAttempts: 1,
      timeoutMs: 10,
      async getTargets() {
        return [
          {
            type: "page",
            url: "app://-/index.html",
            webSocketDebuggerUrl:
              "ws://127.0.0.1:56711/devtools/page/main-renderer",
          },
        ];
      },
      createConnection() {
        return {
          async connect() {
            return new Promise(() => {});
          },
          close() {
            closeCount += 1;
          },
        };
      },
    }),
    (error) => error.code === "cdp-timeout",
  );
  assert.equal(closeCount, 1);
});

test("injectRendererViaCdp refuses to inject when DOM readiness is incomplete", async () => {
  const { injectRendererViaCdp } = await loadLauncher();
  const expressions = [];

  await assert.rejects(
    injectRendererViaCdp(56711, "body {}", {
      maxAttempts: 1,
      async getTargets() {
        return [
          {
            type: "page",
            url: "app://-/index.html",
            webSocketDebuggerUrl:
              "ws://127.0.0.1:56711/devtools/page/main-renderer",
          },
        ];
      },
      createConnection() {
        return {
          async connect() {},
          async evaluate(expression) {
            expressions.push(expression);
            return {
              hasHead: true,
              hasBody: false,
              windowType: "electron",
            };
          },
          close() {},
        };
      },
    }),
    /renderer is not ready/,
  );
  assert.equal(expressions.length, 1);
  assert.equal(
    expressions.some((expression) => expression.includes("const priorElement")),
    false,
  );
});

test("waitForActivePort ignores stale discovery data from an earlier launch", async () => {
  const { waitForActivePort } = await loadLauncher();
  const directory = await mkdtemp(path.join(tmpdir(), "codex-cdp-port-"));
  const activePortPath = path.join(directory, "DevToolsActivePort");

  try {
    await writeFile(
      activePortPath,
      "45555\n/devtools/browser/stale-browser\n",
    );
    await utimes(activePortPath, new Date(0), new Date(0));
    // Keep the fixture independent of filesystem timestamp granularity.
    const launchStartedAt = 1_000;
    let sleepCount = 0;

    const result = await waitForActivePort(activePortPath, launchStartedAt, {
      maxAttempts: 2,
      async sleep() {
        sleepCount += 1;
        await writeFile(
          activePortPath,
          "56711\n/devtools/browser/current-browser\n",
        );
        await utimes(activePortPath, new Date(2_000), new Date(2_000));
      },
    });

    assert.deepEqual(result, {
      port: 56711,
      browserPath: "/devtools/browser/current-browser",
    });
    assert.equal(sleepCount, 1);
    assert.match(await readFile(activePortPath, "utf8"), /current-browser/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("prepareActivePortFile removes only a regular stale discovery file", async () => {
  const { prepareActivePortFile } = await loadLauncher();
  const directory = await mkdtemp(path.join(tmpdir(), "codex-cdp-port-"));
  const activePortPath = path.join(directory, "DevToolsActivePort");
  const symlinkPath = path.join(directory, "DevToolsActivePort-link");

  try {
    await writeFile(activePortPath, "stale");
    assert.equal(await prepareActivePortFile(activePortPath), true);
    await assert.rejects(readFile(activePortPath), /ENOENT/);

    await writeFile(activePortPath, "target");
    await symlink(activePortPath, symlinkPath);
    await assert.rejects(
      prepareActivePortFile(symlinkPath),
      /regular file/,
    );
    assert.equal(await readFile(activePortPath, "utf8"), "target");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("waitForActivePort rejects a non-file discovery path", async () => {
  const { waitForActivePort } = await loadLauncher();

  await assert.rejects(
    waitForActivePort("/profile/DevToolsActivePort", 0, {
      maxAttempts: 1,
      async lstat() {
        return { isFile: () => false, mtimeMs: Date.now() };
      },
      async readFile() {
        throw new Error("must not read a non-file");
      },
    }),
    /regular file/,
  );
});

test("verifyBrowserEndpoint ties the browser UUID and port to the launched PID", async () => {
  const { verifyBrowserEndpoint } = await loadLauncher();
  const calls = [];

  const result = await verifyBrowserEndpoint(
    56711,
    "/devtools/browser/current-browser",
    800,
    {
      async getBrowserVersion(port) {
        calls.push(`version:${port}`);
        return {
          webSocketDebuggerUrl:
            "ws://127.0.0.1:56711/devtools/browser/current-browser",
        };
      },
      async portOwnedByPid(pid, port) {
        calls.push(`owner:${pid}:${port}`);
        return true;
      },
      async sleep() {},
    },
  );

  assert.deepEqual(result, {
    webSocketDebuggerUrl:
      "ws://127.0.0.1:56711/devtools/browser/current-browser",
  });
  assert.deepEqual(calls, ["version:56711", "owner:800:56711"]);
});

test("verifyBrowserEndpoint rejects a mismatched browser UUID", async () => {
  const { verifyBrowserEndpoint } = await loadLauncher();

  await assert.rejects(
    verifyBrowserEndpoint(
      56711,
      "/devtools/browser/current-browser",
      800,
      {
        async getBrowserVersion() {
          return {
            webSocketDebuggerUrl:
              "ws://127.0.0.1:56711/devtools/browser/different-browser",
          };
        },
        async portOwnedByPid() {
          throw new Error("must not inspect a mismatched endpoint");
        },
      },
    ),
    /browser endpoint does not match/,
  );
});

test("launchOfficialApp starts the signed app with an ephemeral loopback CDP port", async () => {
  const { launchOfficialApp } = await loadLauncher();
  const child = new EventEmitter();
  child.pid = 800;
  let unrefCount = 0;
  child.unref = () => {
    unrefCount += 1;
  };
  let invocation;

  const resultPromise = launchOfficialApp({
    spawn(executable, args, options) {
      invocation = { executable, args, options };
      queueMicrotask(() => child.emit("spawn"));
      return child;
    },
  });

  assert.deepEqual(await resultPromise, { pid: 800 });
  assert.deepEqual(invocation, {
    executable: "/Applications/ChatGPT.app/Contents/MacOS/ChatGPT",
    args: [
      "--remote-debugging-address=127.0.0.1",
      "--remote-debugging-port=0",
    ],
    options: { detached: true, stdio: "ignore" },
  });
  assert.equal(unrefCount, 1);
});

test("launchFullWidth verifies, launches, discovers, and injects in order", async () => {
  const { launchFullWidth } = await loadLauncher();
  const calls = [];

  const result = await launchFullWidth({
    activePortPath: "/tmp/profile/DevToolsActivePort",
    cssText: "body { color: red; }",
    now() {
      return 123456;
    },
    async processList() {
      calls.push("process-list");
      return "";
    },
    async verifyOfficialApp() {
      calls.push("verify-signature");
    },
    async prepareActivePortFile(activePortPath) {
      calls.push(`prepare:${activePortPath}`);
    },
    async launchApp() {
      calls.push("launch-app");
      return { pid: 800 };
    },
    async waitForActivePort(activePortPath, launchStartedAt) {
      calls.push(`discover:${activePortPath}:${launchStartedAt}`);
      return {
        port: 56711,
        browserPath: "/devtools/browser/current-browser",
      };
    },
    async verifyBrowserEndpoint(port, browserPath, pid) {
      calls.push(`verify-endpoint:${port}:${browserPath}:${pid}`);
    },
    async injectRenderer(port, cssText, options = {}) {
      calls.push(`inject:${port}:${cssText}:${Boolean(options.keepAlive)}`);
      return {
        ok: true,
        windowType: "electron",
        threadWidth: "90%",
        composerWidth: "90%",
      };
    },
  });

  assert.deepEqual(calls, [
    "process-list",
    "verify-signature",
    "prepare:/tmp/profile/DevToolsActivePort",
    "launch-app",
    "discover:/tmp/profile/DevToolsActivePort:123456",
    "verify-endpoint:56711:/devtools/browser/current-browser:800",
    "inject:56711:body { color: red; }:false",
  ]);
  assert.deepEqual(result, {
    ok: true,
    pid: 800,
    port: 56711,
    probe: {
      ok: true,
      windowType: "electron",
      threadWidth: "90%",
      composerWidth: "90%",
    },
  });
});

test("runLauncherCli returns a concise failure for the app wrapper", async () => {
  const { runLauncherCli } = await loadLauncher();
  const stdout = [];
  const stderr = [];

  const exitCode = await runLauncherCli({
    async launchFullWidth() {
      const error = new Error("Quit Codex first");
      error.code = "app-already-running";
      throw error;
    },
    writeStdout(text) {
      stdout.push(text);
    },
    writeStderr(text) {
      stderr.push(text);
    },
  });

  assert.equal(exitCode, 1);
  assert.deepEqual(stdout, []);
  assert.deepEqual(stderr, [
    '{"ok":false,"code":"app-already-running","error":"Quit Codex first"}\n',
  ]);
});
