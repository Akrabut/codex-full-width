import assert from "node:assert/strict";
import { access, rm } from "node:fs/promises";

export async function cleanupFixture({ browser, browserExited, server, profile }, kill = process.kill) {
  try {
    if (browser?.exitCode === null && browser?.signalCode === null) {
      try { kill(-browser.pid, "SIGKILL"); }
      catch (error) { if (error?.code !== "ESRCH") throw error; }
      await browserExited;
    }
  } finally {
    try {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    } finally {
      await rm(profile, { recursive: true, force: true });
      await assert.rejects(access(profile), { code: "ENOENT" });
    }
  }
}
