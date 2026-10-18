import {
  execFile as execFileCallback,
  spawn as spawnChild,
} from "node:child_process";
import { lstat, readFile, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import {
  FULL_WIDTH_CSS,
  InspectorConnection,
  MAIN_EXECUTABLE,
  processList as defaultProcessList,
  verifyOfficialApp as defaultVerifyOfficialApp,
} from "./codex-full-width.mjs";

const execFile = promisify(execFileCallback);

const DEFAULT_ACTIVE_PORT_PATH = path.join(
  homedir(),
  "Library",
  "Application Support",
  "Codex",
  "DevToolsActivePort",
);

export function selectRendererTargetUrl(targets, port) {
  const matches = targets.filter(
    (candidate) =>
      candidate.type === "page" && candidate.url === "app://-/index.html",
  );
  if (matches.length > 1) {
    throw new Error("Expected exactly one primary Codex renderer");
  }
  const [target] = matches;
  if (!target?.webSocketDebuggerUrl) {
    const error = new Error("The primary Codex renderer was not found");
    error.code = "renderer-not-found";
    throw error;
  }

  const url = new URL(target.webSocketDebuggerUrl);
  const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);
  if (
    url.protocol !== "ws:" ||
    !loopbackHosts.has(url.hostname) ||
    url.port !== String(port)
  ) {
    throw new Error("The Codex renderer endpoint is not on the expected loopback port");
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^\/devtools\/page\/[A-Za-z0-9-]+$/.test(url.pathname)
  ) {
    throw new Error("The Codex renderer is not an expected DevTools page endpoint");
  }
  return target.webSocketDebuggerUrl;
}

export function parseDevToolsActivePort(contents) {
  const lines = String(contents).trim().split(/\r?\n/);
  const [portText, browserPath] = lines;
  const port = Number(portText);
  if (
    lines.length !== 2 ||
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    !/^\/devtools\/browser\/[A-Za-z0-9-]+$/.test(browserPath ?? "")
  ) {
    throw new Error("DevToolsActivePort is malformed");
  }
  return { port, browserPath };
}

export async function prepareActivePortFile(activePortPath, overrides = {}) {
  const inspectPath = overrides.lstat ?? lstat;
  const remove = overrides.unlink ?? unlink;
  let details;
  try {
    details = await inspectPath(activePortPath);
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
  if (!details.isFile()) {
    throw new Error("DevToolsActivePort is not a regular file");
  }
  await remove(activePortPath);
  return true;
}

export async function waitForActivePort(
  activePortPath,
  launchStartedAt,
  overrides = {},
) {
  const inspectPath = overrides.lstat ?? lstat;
  const read = overrides.readFile ?? readFile;
  const sleep = overrides.sleep ?? defaultSleep;
  const maxAttempts = overrides.maxAttempts ?? 100;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    let details;
    try {
      details = await inspectPath(activePortPath);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    if (details && !details.isFile()) {
      throw new Error("DevToolsActivePort is not a regular file");
    }
    if (details?.mtimeMs >= launchStartedAt) {
      try {
        return parseDevToolsActivePort(await read(activePortPath, "utf8"));
      } catch (error) {
        const retryable =
          error?.code === "ENOENT" ||
          error?.message === "DevToolsActivePort is malformed";
        if (!retryable) throw error;
      }
    }
    if (attempt + 1 < maxAttempts) await sleep(100);
  }

  const error = new Error("Codex did not publish a fresh DevToolsActivePort");
  error.code = "cdp-unavailable";
  throw error;
}

export function findRunningMainPid(processes) {
  for (const line of String(processes).split("\n")) {
    const match = line.match(/^\s*(\d+)\s+(\S+)(?:\s|$)/);
    if (match?.[2] === MAIN_EXECUTABLE) return Number(match[1]);
  }
  return null;
}

export async function launchOfficialApp(overrides = {}) {
  const spawn = overrides.spawn ?? spawnChild;
  const child = spawn(
    MAIN_EXECUTABLE,
    [
      "--remote-debugging-address=127.0.0.1",
      "--remote-debugging-port=0",
    ],
    { detached: true, stdio: "ignore" },
  );
  await new Promise((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", reject);
  });
  child.unref();
  return { pid: child.pid };
}

export async function launchFullWidth(overrides = {}) {
  const list = overrides.processList ?? defaultProcessList;
  const pid = findRunningMainPid(await list());
  if (pid) {
    const error = new Error(
      "Codex is already running. Quit it, then open Codex Full Width.",
    );
    error.code = "app-already-running";
    throw error;
  }
  const verify = overrides.verifyOfficialApp ?? defaultVerifyOfficialApp;
  const launch = overrides.launchApp ?? launchOfficialApp;
  const prepare =
    overrides.prepareActivePortFile ?? prepareActivePortFile;
  const waitForPort = overrides.waitForActivePort ?? waitForActivePort;
  const verifyEndpoint =
    overrides.verifyBrowserEndpoint ?? verifyBrowserEndpoint;
  const inject = overrides.injectRenderer ?? injectRendererViaCdp;
  const activePortPath =
    overrides.activePortPath ?? DEFAULT_ACTIVE_PORT_PATH;
  const cssText = overrides.cssText ?? FULL_WIDTH_CSS;
  const now = overrides.now ?? Date.now;

  await verify();
  await prepare(activePortPath);
  const launchStartedAt = now();
  const launched = await launch();
  const { port, browserPath } = await waitForPort(
    activePortPath,
    launchStartedAt,
  );
  await verifyEndpoint(port, browserPath, launched.pid);
  const probe = await inject(port, cssText);
  return { ok: true, pid: launched.pid, port, probe };
}

export function buildRendererInjection(cssText) {
  const css = JSON.stringify(String(cssText));
  return `(() => {
    const styleId = "local-codex-full-width-style-v1";
    const priorElement = document.getElementById(styleId);
    const priorText = priorElement?.textContent ?? null;
    let element = priorElement;
    const rollback = () => {
      if (priorElement) priorElement.textContent = priorText;
      else element?.remove();
    };
    try {
      if (!element) {
        element = document.createElement("style");
        element.id = styleId;
        (document.head ?? document.documentElement).appendChild(element);
      }
      element.textContent = ${css};
      const bodyStyle = getComputedStyle(document.body);
      const windowType = document.documentElement.dataset.codexWindowType;
      const threadWidth = bodyStyle
        .getPropertyValue("--thread-content-max-width")
        .trim();
      const composerWidth = bodyStyle
        .getPropertyValue("--composer-adjacent-max-width")
        .trim();
      const result = {
        ok:
          windowType === "electron" &&
          threadWidth === "90%" &&
          composerWidth === "90%",
        windowType,
        threadWidth,
        composerWidth,
      };
      if (!result.ok) rollback();
      return result;
    } catch (error) {
      rollback();
      throw error;
    }
  })()`;
}

function buildRendererRestoration(priorText) {
  return `(() => {
    const priorText = ${JSON.stringify(priorText ?? null)};
    const styleId = "local-codex-full-width-style-v1";
    let element = document.getElementById(styleId);
    if (priorText === null) element?.remove();
    else {
      if (!element) {
        element = document.createElement("style");
        element.id = styleId;
        (document.head ?? document.documentElement).appendChild(element);
      }
      element.textContent = priorText;
    }
  })()`;
}

async function fetchCdpJson(url) {
  try {
    const response = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(500),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } catch (cause) {
    const error = new Error("Codex CDP discovery is not ready", { cause });
    error.code = "cdp-discovery-pending";
    throw error;
  }
}

async function defaultGetTargets(port) {
  return fetchCdpJson(`http://127.0.0.1:${port}/json/list`);
}

async function defaultGetBrowserVersion(port) {
  return fetchCdpJson(`http://127.0.0.1:${port}/json/version`);
}

export async function portOwnedByPid(pid, port) {
  try {
    const { stdout } = await execFile("/usr/sbin/lsof", [
      "-nP",
      "-a",
      "-p",
      String(pid),
      `-iTCP@127.0.0.1:${port}`,
      "-sTCP:LISTEN",
    ]);
    return stdout
      .trim()
      .split("\n")
      .slice(1)
      .some((line) => line.trim().split(/\s+/)[1] === String(pid));
  } catch {
    return false;
  }
}

export function validateBrowserEndpoint(version, port, browserPath) {
  if (!version?.webSocketDebuggerUrl) {
    throw new Error("The Codex browser endpoint is missing");
  }
  const url = new URL(version.webSocketDebuggerUrl);
  if (
    url.protocol !== "ws:" ||
    url.hostname !== "127.0.0.1" ||
    url.port !== String(port) ||
    url.pathname !== browserPath ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("The Codex browser endpoint does not match this launch");
  }
  return version;
}

const defaultSleep = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

export async function verifyBrowserEndpoint(
  port,
  browserPath,
  pid,
  overrides = {},
) {
  const getBrowserVersion =
    overrides.getBrowserVersion ?? defaultGetBrowserVersion;
  const ownsPort = overrides.portOwnedByPid ?? portOwnedByPid;
  const sleep = overrides.sleep ?? defaultSleep;
  const maxAttempts = overrides.maxAttempts ?? 100;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const version = validateBrowserEndpoint(
        await getBrowserVersion(port),
        port,
        browserPath,
      );
      if (await ownsPort(pid, port)) return version;
    } catch (error) {
      if (error?.code !== "cdp-discovery-pending") throw error;
    }
    if (attempt + 1 < maxAttempts) await sleep(100);
  }

  const error = new Error("The Codex debugging port is not owned by the launched app");
  error.code = "cdp-owner-mismatch";
  throw error;
}

export async function withTimeout(operation, timeoutMs, message) {
  let timeoutId;
  const timeout = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      const error = new Error(message);
      error.code = "cdp-timeout";
      reject(error);
    }, timeoutMs);
  });
  try {
    return await Promise.race([operation, timeout]);
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function injectRendererViaCdp(port, cssText, overrides = {}) {
  const getTargets = overrides.getTargets ?? defaultGetTargets;
  const sleep = overrides.sleep ?? defaultSleep;
  const maxAttempts = overrides.maxAttempts ?? 100;
  const timeoutMs = overrides.timeoutMs ?? 2000;
  const createConnection =
    overrides.createConnection ??
    ((url) => new InspectorConnection(url, globalThis.WebSocket));

  let connection;
  for (let attempt = 0; attempt < maxAttempts && !connection; attempt += 1) {
    let candidate;
    let connecting = false;
    try {
      const targetUrl = selectRendererTargetUrl(await getTargets(port), port);
      candidate = createConnection(targetUrl);
      connecting = true;
      await withTimeout(
        candidate.connect(),
        timeoutMs,
        "Timed out connecting to the Codex renderer",
      );
      connection = candidate;
    } catch (error) {
      candidate?.close();
      const retryable =
        connecting ||
        error?.code === "renderer-not-found" ||
        error?.code === "cdp-discovery-pending";
      if (!retryable) throw error;
      if (attempt + 1 === maxAttempts) throw error;
      await sleep(100);
    }
  }

  let injectionAttempted = false;
  let priorStyleText = null;
  try {
    let readiness;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      readiness = await withTimeout(
        connection.evaluate(
          '({ hasHead: Boolean(document.head), hasBody: Boolean(document.body), windowType: document.documentElement?.dataset?.codexWindowType, priorStyleText: document.getElementById?.("local-codex-full-width-style-v1")?.textContent ?? null })',
        ),
        timeoutMs,
        "Timed out waiting for the Codex renderer",
      );
      if (
        readiness?.hasHead &&
        readiness?.hasBody &&
        readiness?.windowType === "electron"
      ) {
        break;
      }
      if (attempt + 1 < maxAttempts) await sleep(100);
    }
    if (
      !readiness?.hasHead ||
      !readiness?.hasBody ||
      readiness?.windowType !== "electron"
    ) {
      throw new Error("The Codex renderer is not ready");
    }
    priorStyleText = readiness.priorStyleText ?? null;

    injectionAttempted = true;
    const result = await withTimeout(
      connection.evaluate(buildRendererInjection(cssText)),
      timeoutMs,
      "Timed out applying the Codex width style",
    );
    if (!result?.ok) {
      const error = new Error("The Codex width probe failed");
      error.code = "width-probe-failed";
      throw error;
    }
    return result;
  } catch (error) {
    if (injectionAttempted) {
      try {
        await withTimeout(
          connection.evaluate(buildRendererRestoration(priorStyleText)),
          Math.min(timeoutMs, 500),
          "Timed out rolling back the Codex width style",
        );
      } catch {}
    }
    throw error;
  } finally {
    connection.close();
  }
}

export async function runLauncherCli(overrides = {}) {
  const launch = overrides.launchFullWidth ?? launchFullWidth;
  const writeStdout =
    overrides.writeStdout ?? ((text) => process.stdout.write(text));
  const writeStderr =
    overrides.writeStderr ?? ((text) => process.stderr.write(text));
  try {
    const result = await launch();
    writeStdout(`${JSON.stringify(result)}\n`);
    return 0;
  } catch (error) {
    writeStderr(
      `${JSON.stringify({
        ok: false,
        code: error?.code ?? "launcher-failed",
        error: String(error?.message ?? error),
      })}\n`,
    );
    return 1;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = await runLauncherCli();
}
