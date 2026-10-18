import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { requireMacOS, requirePaths } from "./helpers/prerequisites.mjs";

requireMacOS("npm run test:macos");
requirePaths("npm run test:macos", [
  "/Applications/ChatGPT.app/Contents/Info.plist",
  "/Applications/ChatGPT.app/Contents/Resources/electron.icns",
  "/Applications/ChatGPT.app/Contents/Resources/Assets.car",
  "/usr/bin/codesign", "/usr/bin/plutil", "/usr/bin/iconutil", "/usr/sbin/lsof",
]);

const ROOT = path.resolve(import.meta.dirname, "..");
const INSTALL = path.join(ROOT, "scripts", "install.sh");
const UNINSTALL = path.join(ROOT, "scripts", "uninstall.sh");

function run(script, args, installRoot, nodeBin = process.execPath, iconDefaults = null) {
  const defaultsDouble = path.join(installRoot, "icon-defaults");
  writeFileSync(defaultsDouble, iconDefaults ?? "#!/bin/bash\nexit 1\n");
  chmodSync(defaultsDouble, 0o700);
  return execFileSync("/bin/bash", [script, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      CODEX_FULL_WIDTH_INSTALL_ROOT: installRoot,
      CODEX_FULL_WIDTH_NODE: nodeBin,
      CODEX_FULL_WIDTH_NO_LAUNCHCTL: "1",
      CODEX_FULL_WIDTH_DEFAULTS: defaultsDouble,
    },
  });
}

function installedWrapper(installRoot) {
  return path.join(
    installRoot,
    "Applications",
    "Codex Full Width.app",
    "Contents",
    "MacOS",
    "codex-full-width-launcher",
  );
}

function writeLaunchctlDouble(installRoot) {
  const executable = path.join(installRoot, "fake-launchctl");
  writeFileSync(
    executable,
    `#!/bin/bash
case "\${1:-}" in
  disable)
    exit 0
    ;;
  bootout)
    printf '%s\\n' 'simulated bootout failure' >&2
    exit 23
    ;;
  print)
    if [[ "\${2:-}" == */local.codex-full-width.helper ]]; then
      if [[ "\${FAKE_LAUNCHCTL_SERVICE_PRESENT:-0}" == "1" ]]; then
        exit 0
      fi
      exit 113
    fi
    if [[ "\${FAKE_LAUNCHCTL_DOMAIN_AVAILABLE:-1}" == "1" ]]; then
      exit 0
    fi
    printf '%s\\n' 'simulated domain lookup failure' >&2
    exit 77
    ;;
  *)
    exit 64
    ;;
esac
`,
  );
  chmodSync(executable, 0o700);
  return executable;
}

test("installer stages a one-click app without a LaunchAgent", () => {
  const installRoot = mkdtempSync(path.join(tmpdir(), "codex-full-width-"));
  try {
    run(INSTALL, [], installRoot);

    const supportDir = path.join(
      installRoot,
      "Library",
      "Application Support",
      "CodexFullWidth",
    );
    const helper = path.join(supportDir, "cdp-launcher.mjs");
    const app = path.join(
      installRoot,
      "Applications",
      "Codex Full Width.app",
    );
    const executable = path.join(
      app,
      "Contents",
      "MacOS",
      "codex-full-width-launcher",
    );
    const infoPlist = path.join(app, "Contents", "Info.plist");
    const icon = path.join(app, "Contents", "Resources", "electron.icns");
    const plist = path.join(
      installRoot,
      "Library",
      "LaunchAgents",
      "local.codex-full-width.helper.plist",
    );
    const wrapper = readFileSync(executable, "utf8");
    const info = readFileSync(infoPlist, "utf8");

    assert.equal(statSync(helper).isFile(), true);
    assert.equal(
      readFileSync(helper, "utf8"),
      readFileSync(path.join(ROOT, "src", "cdp-launcher.mjs"), "utf8"),
    );
    assert.equal(statSync(executable).mode & 0o100, 0o100);
    assert.equal(statSync(executable).mode & 0o077, 0);
    assert.match(wrapper, new RegExp(process.execPath.replaceAll("/", "\\/")));
    assert.match(wrapper, /cdp-launcher\.mjs/);
    assert.doesNotMatch(wrapper, /--watch|SIGUSR1/);
    assert.match(info, /<string>Codex Full Width<\/string>/);
    assert.match(info, /<string>local\.codex-full-width\.launcher<\/string>/);
    assert.equal(statSync(icon).isFile(), true);
    assert.equal(existsSync(plist), false);
  } finally {
    rmSync(installRoot, { recursive: true, force: true });
  }
});

test(`${path.relative(ROOT, INSTALL)} inherits the original app's icon catalog and fallback`, () => {
  const installRoot = mkdtempSync(path.join(tmpdir(), "codex-full-width-"));
  const originalResources = "/Applications/ChatGPT.app/Contents/Resources";
  const originalInfo = JSON.parse(execFileSync("/usr/bin/plutil", [
    "-convert", "json", "-o", "-", "/Applications/ChatGPT.app/Contents/Info.plist",
  ], { encoding: "utf8" }));
  try {
    run(INSTALL, [], installRoot);
    const contents = path.join(installRoot, "Applications", "Codex Full Width.app", "Contents");
    const info = JSON.parse(execFileSync("/usr/bin/plutil", [
      "-convert", "json", "-o", "-", path.join(contents, "Info.plist"),
    ], { encoding: "utf8" }));
    assert.equal(info.CFBundleIconName, originalInfo.CFBundleIconName);
    assert.deepEqual(
      readFileSync(path.join(contents, "Resources", "Assets.car")),
      readFileSync(path.join(originalResources, "Assets.car")),
    );
    assert.deepEqual(
      readFileSync(path.join(contents, "Resources", info.CFBundleIconFile)),
      readFileSync(path.join(originalResources, originalInfo.CFBundleIconFile)),
    );
  } finally {
    rmSync(installRoot, { recursive: true, force: true });
  }
});

for (const [preference, savedResource, expectedResource] of [
  ["space-system", "icon-space-light.png", "icon-space-dark.png"],
  ["codex-light", "icon-codex-light.png", "icon-codex-light.png"],
]) {
  test(`${path.relative(ROOT, INSTALL)} uses the selected ${preference} Dock artwork`, () => {
    const installRoot = mkdtempSync(path.join(tmpdir(), "codex-full-width-"));
    try {
      // The native plugin resolves system-following choices against current
      // appearance; its cached resource name can still say "light".
      const defaultsDouble = `#!/bin/bash
case "$*" in
'read com.openai.codex DockIconPreference') printf '%s\\n' '${preference}' ;;
'read com.openai.codex DockIconResourceName') printf '%s\\n' '${savedResource}' ;;
'read -g AppleInterfaceStyle') printf '%s\\n' 'Dark' ;;
*) exit 1 ;;
esac
`;
      run(INSTALL, [], installRoot, process.execPath, defaultsDouble);
      const contents = path.join(installRoot, "Applications", "Codex Full Width.app", "Contents");
      const info = JSON.parse(execFileSync("/usr/bin/plutil", [
        "-convert", "json", "-o", "-", path.join(contents, "Info.plist"),
      ], { encoding: "utf8" }));
      assert.equal(info.CFBundleIconName, undefined, "The default catalog must not override the selected artwork");
      const expectedIcon = path.join(installRoot, "expected.icns");
      const expectedSet = path.join(installRoot, "Expected.iconset");
      mkdirSync(expectedSet);
      writeFileSync(path.join(expectedSet, "icon_512x512@2x.png"),
        readFileSync(`/Applications/ChatGPT.app/Contents/Resources/${expectedResource}`));
      execFileSync("/usr/bin/iconutil", ["--convert", "icns", "--output", expectedIcon, expectedSet]);
      assert.deepEqual(readFileSync(path.join(contents, "Resources", info.CFBundleIconFile)), readFileSync(expectedIcon));
      execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", path.dirname(contents)]);
    } finally {
      rmSync(installRoot, { recursive: true, force: true });
    }
  });
}

test("installer rejects a Node runtime without the required web APIs", () => {
  const installRoot = mkdtempSync(path.join(tmpdir(), "codex-full-width-"));
  try {
    const incompatibleNode = path.join(installRoot, "incompatible-node");
    writeFileSync(incompatibleNode, "#!/bin/bash\nexit 1\n");
    chmodSync(incompatibleNode, 0o700);

    const result = spawnSync("/bin/bash", [INSTALL], {
      cwd: ROOT,
      encoding: "utf8",
      env: {
        ...process.env,
        CODEX_FULL_WIDTH_INSTALL_ROOT: installRoot,
        CODEX_FULL_WIDTH_NODE: incompatibleNode,
        CODEX_FULL_WIDTH_NO_LAUNCHCTL: "1",
      },
    });

    assert.equal(result.status, 2);
    assert.match(result.stderr, /Node\.js 22 or newer/);
    assert.equal(
      existsSync(path.join(installRoot, "Applications", "Codex Full Width.app")),
      false,
    );
    assert.equal(
      existsSync(
        path.join(
          installRoot,
          "Library",
          "Application Support",
          "CodexFullWidth",
        ),
      ),
      false,
    );
  } finally {
    rmSync(installRoot, { recursive: true, force: true });
  }
});

test("installer reports a missing Node runtime before writing artifacts", () => {
  const installRoot = mkdtempSync(path.join(tmpdir(), "codex-full-width-"));
  try {
    const toolDir = path.join(installRoot, "tools");
    const dirnameTool = path.join(toolDir, "dirname");
    mkdirSync(toolDir, { recursive: true });
    writeFileSync(
      dirnameTool,
      `#!/bin/bash
value="\${1:-}"
if [[ "$value" == */* ]]; then
  printf '%s\\n' "\${value%/*}"
else
  printf '%s\\n' '.'
fi
`,
    );
    chmodSync(dirnameTool, 0o700);

    const result = spawnSync("/bin/bash", [INSTALL], {
      cwd: ROOT,
      encoding: "utf8",
      env: {
        HOME: process.env.HOME,
        PATH: toolDir,
        CODEX_FULL_WIDTH_INSTALL_ROOT: installRoot,
        CODEX_FULL_WIDTH_NODE: "",
        CODEX_FULL_WIDTH_NO_LAUNCHCTL: "1",
      },
    });

    assert.equal(result.status, 2);
    assert.match(result.stderr, /Node\.js 22 or newer/);
    assert.equal(
      existsSync(path.join(installRoot, "Applications", "Codex Full Width.app")),
      false,
    );
  } finally {
    rmSync(installRoot, { recursive: true, force: true });
  }
});

test("installer aborts before replacing artifacts when legacy bootout fails", () => {
  const installRoot = mkdtempSync(path.join(tmpdir(), "codex-full-width-"));
  try {
    const staleAgent = path.join(
      installRoot,
      "Library",
      "LaunchAgents",
      "local.codex-full-width.helper.plist",
    );
    mkdirSync(path.dirname(staleAgent), { recursive: true });
    writeFileSync(staleAgent, "legacy agent must remain on failure");
    const launchctl = writeLaunchctlDouble(installRoot);

    const result = spawnSync("/bin/bash", [INSTALL], {
      cwd: ROOT,
      encoding: "utf8",
      env: {
        ...process.env,
        CODEX_FULL_WIDTH_INSTALL_ROOT: installRoot,
        CODEX_FULL_WIDTH_NODE: process.execPath,
        CODEX_FULL_WIDTH_LAUNCHCTL: launchctl,
        CODEX_FULL_WIDTH_NO_LAUNCHCTL: "0",
        FAKE_LAUNCHCTL_SERVICE_PRESENT: "1",
      },
    });

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Failed to unload legacy LaunchAgent/);
    assert.match(result.stderr, /simulated bootout failure/);
    assert.equal(
      readFileSync(staleAgent, "utf8"),
      "legacy agent must remain on failure",
    );
    assert.equal(
      existsSync(path.join(installRoot, "Applications", "Codex Full Width.app")),
      false,
    );
  } finally {
    rmSync(installRoot, { recursive: true, force: true });
  }
});

test("installer tolerates bootout failure only when the legacy service is absent", () => {
  const installRoot = mkdtempSync(path.join(tmpdir(), "codex-full-width-"));
  try {
    const staleAgent = path.join(
      installRoot,
      "Library",
      "LaunchAgents",
      "local.codex-full-width.helper.plist",
    );
    mkdirSync(path.dirname(staleAgent), { recursive: true });
    writeFileSync(staleAgent, "stale unloaded agent");
    const launchctl = writeLaunchctlDouble(installRoot);

    const result = spawnSync("/bin/bash", [INSTALL], {
      cwd: ROOT,
      encoding: "utf8",
      env: {
        ...process.env,
        CODEX_FULL_WIDTH_INSTALL_ROOT: installRoot,
        CODEX_FULL_WIDTH_NODE: process.execPath,
        CODEX_FULL_WIDTH_LAUNCHCTL: launchctl,
        CODEX_FULL_WIDTH_NO_LAUNCHCTL: "0",
        FAKE_LAUNCHCTL_SERVICE_PRESENT: "0",
      },
    });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(staleAgent), false);
    assert.equal(
      existsSync(path.join(installRoot, "Applications", "Codex Full Width.app")),
      true,
    );
  } finally {
    rmSync(installRoot, { recursive: true, force: true });
  }
});

test("installer aborts when it cannot confirm the launchd domain", () => {
  const installRoot = mkdtempSync(path.join(tmpdir(), "codex-full-width-"));
  try {
    const staleAgent = path.join(
      installRoot,
      "Library",
      "LaunchAgents",
      "local.codex-full-width.helper.plist",
    );
    mkdirSync(path.dirname(staleAgent), { recursive: true });
    writeFileSync(staleAgent, "legacy agent must remain when lookup fails");
    const launchctl = writeLaunchctlDouble(installRoot);

    const result = spawnSync("/bin/bash", [INSTALL], {
      cwd: ROOT,
      encoding: "utf8",
      env: {
        ...process.env,
        CODEX_FULL_WIDTH_INSTALL_ROOT: installRoot,
        CODEX_FULL_WIDTH_NODE: process.execPath,
        CODEX_FULL_WIDTH_LAUNCHCTL: launchctl,
        CODEX_FULL_WIDTH_NO_LAUNCHCTL: "0",
        FAKE_LAUNCHCTL_SERVICE_PRESENT: "0",
        FAKE_LAUNCHCTL_DOMAIN_AVAILABLE: "0",
      },
    });

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Could not confirm legacy LaunchAgent removal/);
    assert.equal(
      readFileSync(staleAgent, "utf8"),
      "legacy agent must remain when lookup fails",
    );
    assert.equal(
      existsSync(path.join(installRoot, "Applications", "Codex Full Width.app")),
      false,
    );
  } finally {
    rmSync(installRoot, { recursive: true, force: true });
  }
});

test("generated wrapper invokes a pinned Node path containing spaces", () => {
  const installRoot = mkdtempSync(path.join(tmpdir(), "codex-full-width-"));
  try {
    const fakeNode = path.join(installRoot, "fake node");
    const capture = path.join(installRoot, "node-arguments.txt");
    writeFileSync(
      fakeNode,
      `#!/bin/bash
if [[ "\${1:-}" == "-e" ]]; then
  exit 0
fi
printf "%s\\n" "$1" > "$FAKE_NODE_CAPTURE"
`,
    );
    chmodSync(fakeNode, 0o700);
    run(INSTALL, [], installRoot, fakeNode);

    const wrapper = installedWrapper(installRoot);
    writeFileSync(
      wrapper,
      readFileSync(wrapper, "utf8").replace(
        /^\s*CODEX_FULL_WIDTH_ERROR=.*$/m,
        "true",
      ),
    );
    chmodSync(wrapper, 0o700);
    execFileSync("/bin/bash", [wrapper], {
      env: { ...process.env, FAKE_NODE_CAPTURE: capture },
    });

    assert.equal(existsSync(capture), true);
    assert.equal(
      readFileSync(capture, "utf8"),
      path.join(
        installRoot,
        "Library",
        "Application Support",
        "CodexFullWidth",
        "cdp-launcher.mjs",
      ) + "\n",
    );
  } finally {
    rmSync(installRoot, { recursive: true, force: true });
  }
});

test("generated wrapper preserves launcher failures", () => {
  const installRoot = mkdtempSync(path.join(tmpdir(), "codex-full-width-"));
  try {
    const fakeNode = path.join(installRoot, "failing-node");
    writeFileSync(
      fakeNode,
      `#!/bin/bash
if [[ "\${1:-}" == "-e" ]]; then
  exit 0
fi
printf '%s\\n' '{"ok":false,"error":"test failure"}' >&2
exit 9
`,
    );
    chmodSync(fakeNode, 0o700);
    run(INSTALL, [], installRoot, fakeNode);

    const wrapper = installedWrapper(installRoot);
    writeFileSync(
      wrapper,
      readFileSync(wrapper, "utf8").replace(
        /^\s*CODEX_FULL_WIDTH_ERROR=.*$/m,
        "true",
      ),
    );
    chmodSync(wrapper, 0o700);
    const result = spawnSync("/bin/bash", [wrapper], { encoding: "utf8" });

    assert.equal(result.status, 9);
    assert.match(
      readFileSync(
        path.join(
          installRoot,
          "Library",
          "Application Support",
          "CodexFullWidth",
          "launcher.error.log",
        ),
        "utf8",
      ),
      /test failure/,
    );
  } finally {
    rmSync(installRoot, { recursive: true, force: true });
  }
});

test("generated wrapper logs launch results before the helper exits", { timeout: 10000 }, async () => {
  const installRoot = mkdtempSync(path.join(tmpdir(), "codex-full-width-"));
  let child;
  let closed;
  try {
    // Bash is the fixture runtime: its inherited readiness FD acknowledges the
    // stdout write without a second Node startup racing a wall-clock deadline.
    const fakeNode = path.join(installRoot, "long-running-node");
    writeFileSync(fakeNode, `#!/bin/bash
if [[ "\${1:-}" == "-e" ]]; then
  exit 0
fi
printf '%s\\n' '{"ok":true,"test":"live result"}'
printf '%s\\n' ready >&3
read -r release
`);
    chmodSync(fakeNode, 0o700);
    run(INSTALL, [], installRoot, fakeNode);

    const wrapper = installedWrapper(installRoot);
    // Do not show a macOS alert if the fixture fails before its acknowledgement.
    writeFileSync(wrapper, readFileSync(wrapper, "utf8").replace(
      /^\s*CODEX_FULL_WIDTH_ERROR=.*$/m, "true",
    ));
    child = spawn("/bin/bash", [wrapper], {
      stdio: ["pipe", "ignore", "ignore", "pipe"],
    });
    closed = new Promise((resolve) => child.once("close", resolve));
    const ready = once(child.stdio[3], "data", { signal: AbortSignal.timeout(5000) });
    await Promise.race([
      ready,
      closed.then((code) => assert.fail(`wrapper exited before helper readiness (status ${code})`)),
    ]);
    assert.equal(child.exitCode, null, "the wrapper must still be running");
    const logPath = path.join(installRoot, "Library", "Application Support", "CodexFullWidth", "launcher.log");
    assert.match(readFileSync(logPath, "utf8"), /live result/,
      "the acknowledged stdout write must reach the log before the helper exits");
    child.stdin.end("release\n");
    assert.equal(await closed, 0);
  } finally {
    if (child?.exitCode === null && child?.signalCode === null) {
      child.stdin.end("release\n");
      child.kill("SIGTERM");
      await closed;
    }
    rmSync(installRoot, { recursive: true, force: true });
  }
});

test("generated wrapper reports only a bounded current-run error", () => {
  const installRoot = mkdtempSync(path.join(tmpdir(), "codex-full-width-"));
  try {
    const fakeNode = path.join(installRoot, "noisy-failing-node");
    writeFileSync(
      fakeNode,
      `#!/bin/bash
if [[ "\${1:-}" == "-e" ]]; then
  exit 0
fi
printf '%09000d\\n' 0 >&2
printf '%s\\n' 'current failure' >&2
exit 9
`,
    );
    chmodSync(fakeNode, 0o700);
    run(INSTALL, [], installRoot, fakeNode);
    const errorLog = path.join(
      installRoot,
      "Library",
      "Application Support",
      "CodexFullWidth",
      "launcher.error.log",
    );
    writeFileSync(errorLog, "stale prior error\n");
    const alertCapture = path.join(installRoot, "captured-alert.txt");
    const wrapper = installedWrapper(installRoot);
    writeFileSync(
      wrapper,
      readFileSync(wrapper, "utf8").replace(
        /^\s*CODEX_FULL_WIDTH_ERROR=.*$/m,
        '  printf "%s" "$output" > "$TEST_ALERT_CAPTURE"',
      ),
    );
    chmodSync(wrapper, 0o700);
    const result = spawnSync("/bin/bash", [wrapper], {
      encoding: "utf8",
      env: { ...process.env, TEST_ALERT_CAPTURE: alertCapture },
    });

    assert.equal(result.status, 9);
    assert.equal(
      readFileSync(errorLog, "utf8").includes("stale prior error"),
      false,
      "the current error log must replace stale errors",
    );
    const alert = readFileSync(alertCapture, "utf8");
    assert.match(alert, /current failure/);
    assert.ok(Buffer.byteLength(alert) <= 8192);
  } finally {
    rmSync(installRoot, { recursive: true, force: true });
  }
});

test("dry runs resolve only the helper's current-user paths", () => {
  const installRoot = mkdtempSync(path.join(tmpdir(), "codex-full-width-"));
  try {
    const installOutput = run(INSTALL, ["--dry-run"], installRoot);
    const uninstallOutput = run(UNINSTALL, ["--dry-run"], installRoot);
    const expectedSupport = path.join(
      installRoot,
      "Library",
      "Application Support",
      "CodexFullWidth",
    );
    const expectedAgent = path.join(
      installRoot,
      "Library",
      "LaunchAgents",
      "local.codex-full-width.helper.plist",
    );
    const expectedApp = path.join(
      installRoot,
      "Applications",
      "Codex Full Width.app",
    );

    assert.match(installOutput, new RegExp(expectedSupport));
    assert.match(installOutput, new RegExp(expectedAgent));
    assert.match(installOutput, new RegExp(expectedApp));
    assert.match(installOutput, /DISABLE .*local\.codex-full-width\.helper/);
    assert.match(installOutput, /UNLOAD .*local\.codex-full-width\.helper/);
    assert.doesNotMatch(installOutput, /\b(?:LOAD|ENABLE)\b/);
    assert.match(uninstallOutput, new RegExp(expectedSupport));
    assert.match(uninstallOutput, new RegExp(expectedAgent));
    assert.match(uninstallOutput, new RegExp(expectedApp));
    assert.doesNotMatch(installOutput, /WRITE .*ChatGPT\.app/);
    assert.doesNotMatch(uninstallOutput, /REMOVE .*ChatGPT\.app/);
  } finally {
    rmSync(installRoot, { recursive: true, force: true });
  }
});

test("uninstaller removes only the launcher artifacts and stale LaunchAgent", () => {
  const installRoot = mkdtempSync(path.join(tmpdir(), "codex-full-width-"));
  try {
    run(INSTALL, [], installRoot);
    const unrelated = path.join(installRoot, "unrelated.txt");
    execFileSync("/usr/bin/touch", [unrelated]);
    const staleAgent = path.join(
      installRoot,
      "Library",
      "LaunchAgents",
      "local.codex-full-width.helper.plist",
    );
    mkdirSync(path.dirname(staleAgent), { recursive: true });
    writeFileSync(staleAgent, "stale legacy agent");

    run(UNINSTALL, [], installRoot);

    assert.equal(
      statSync(unrelated).isFile(),
      true,
      "unrelated files must be preserved",
    );
    assert.throws(() =>
      statSync(
        path.join(
          installRoot,
          "Library",
          "Application Support",
          "CodexFullWidth",
        ),
      ),
    );
    assert.throws(() =>
      statSync(
        staleAgent,
      ),
    );
    assert.equal(
      existsSync(
        path.join(
          installRoot,
          "Applications",
          "Codex Full Width.app",
        ),
      ),
      false,
    );
  } finally {
    rmSync(installRoot, { recursive: true, force: true });
  }
});

test("uninstaller preserves artifacts when legacy bootout fails", () => {
  const installRoot = mkdtempSync(path.join(tmpdir(), "codex-full-width-"));
  try {
    run(INSTALL, [], installRoot);
    const supportDir = path.join(
      installRoot,
      "Library",
      "Application Support",
      "CodexFullWidth",
    );
    const launcherApp = path.join(
      installRoot,
      "Applications",
      "Codex Full Width.app",
    );
    const staleAgent = path.join(
      installRoot,
      "Library",
      "LaunchAgents",
      "local.codex-full-width.helper.plist",
    );
    mkdirSync(path.dirname(staleAgent), { recursive: true });
    writeFileSync(staleAgent, "legacy agent must remain on failure");
    const launchctl = writeLaunchctlDouble(installRoot);

    const result = spawnSync("/bin/bash", [UNINSTALL], {
      cwd: ROOT,
      encoding: "utf8",
      env: {
        ...process.env,
        CODEX_FULL_WIDTH_INSTALL_ROOT: installRoot,
        CODEX_FULL_WIDTH_LAUNCHCTL: launchctl,
        CODEX_FULL_WIDTH_NO_LAUNCHCTL: "0",
        FAKE_LAUNCHCTL_SERVICE_PRESENT: "1",
      },
    });

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Failed to unload legacy LaunchAgent/);
    assert.match(result.stderr, /simulated bootout failure/);
    assert.equal(existsSync(supportDir), true);
    assert.equal(existsSync(launcherApp), true);
    assert.equal(
      readFileSync(staleAgent, "utf8"),
      "legacy agent must remain on failure",
    );
  } finally {
    rmSync(installRoot, { recursive: true, force: true });
  }
});

test("uninstaller tolerates bootout failure only when the legacy service is absent", () => {
  const installRoot = mkdtempSync(path.join(tmpdir(), "codex-full-width-"));
  try {
    run(INSTALL, [], installRoot);
    const supportDir = path.join(
      installRoot,
      "Library",
      "Application Support",
      "CodexFullWidth",
    );
    const launcherApp = path.join(
      installRoot,
      "Applications",
      "Codex Full Width.app",
    );
    const staleAgent = path.join(
      installRoot,
      "Library",
      "LaunchAgents",
      "local.codex-full-width.helper.plist",
    );
    mkdirSync(path.dirname(staleAgent), { recursive: true });
    writeFileSync(staleAgent, "stale unloaded agent");
    const launchctl = writeLaunchctlDouble(installRoot);

    const result = spawnSync("/bin/bash", [UNINSTALL], {
      cwd: ROOT,
      encoding: "utf8",
      env: {
        ...process.env,
        CODEX_FULL_WIDTH_INSTALL_ROOT: installRoot,
        CODEX_FULL_WIDTH_LAUNCHCTL: launchctl,
        CODEX_FULL_WIDTH_NO_LAUNCHCTL: "0",
        FAKE_LAUNCHCTL_SERVICE_PRESENT: "0",
      },
    });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(supportDir), false);
    assert.equal(existsSync(launcherApp), false);
    assert.equal(existsSync(staleAgent), false);
  } finally {
    rmSync(installRoot, { recursive: true, force: true });
  }
});

test("uninstaller aborts when it cannot confirm the launchd domain", () => {
  const installRoot = mkdtempSync(path.join(tmpdir(), "codex-full-width-"));
  try {
    run(INSTALL, [], installRoot);
    const supportDir = path.join(
      installRoot,
      "Library",
      "Application Support",
      "CodexFullWidth",
    );
    const launcherApp = path.join(
      installRoot,
      "Applications",
      "Codex Full Width.app",
    );
    const staleAgent = path.join(
      installRoot,
      "Library",
      "LaunchAgents",
      "local.codex-full-width.helper.plist",
    );
    mkdirSync(path.dirname(staleAgent), { recursive: true });
    writeFileSync(staleAgent, "legacy agent must remain when lookup fails");
    const launchctl = writeLaunchctlDouble(installRoot);

    const result = spawnSync("/bin/bash", [UNINSTALL], {
      cwd: ROOT,
      encoding: "utf8",
      env: {
        ...process.env,
        CODEX_FULL_WIDTH_INSTALL_ROOT: installRoot,
        CODEX_FULL_WIDTH_LAUNCHCTL: launchctl,
        CODEX_FULL_WIDTH_NO_LAUNCHCTL: "0",
        FAKE_LAUNCHCTL_SERVICE_PRESENT: "0",
        FAKE_LAUNCHCTL_DOMAIN_AVAILABLE: "0",
      },
    });

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Could not confirm legacy LaunchAgent removal/);
    assert.equal(existsSync(supportDir), true);
    assert.equal(existsSync(launcherApp), true);
    assert.equal(
      readFileSync(staleAgent, "utf8"),
      "legacy agent must remain when lookup fails",
    );
  } finally {
    rmSync(installRoot, { recursive: true, force: true });
  }
});
