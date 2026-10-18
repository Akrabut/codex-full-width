import assert from "node:assert/strict";
import { once } from "node:events";
import { access, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { cleanupFixture } from "./helpers/chrome-fixture.mjs";

for (const code of ["ESRCH", "EPERM"]) {
  test(`Chrome kill ${code} still releases the fixture without hiding other kill errors`, async () => {
    const profile = await mkdtemp(path.join(tmpdir(), "codex-width-test-"));
    const server = createServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const failure = Object.assign(new Error("Isolated Chrome group kill failed"), { code });
    try {
      const operation = cleanupFixture({ browser: { pid: 12345, exitCode: null, signalCode: null }, browserExited: Promise.resolve(), server, profile }, (pid, signal) => {
        assert.equal(pid, -12345);
        assert.equal(signal, "SIGKILL");
        throw failure;
      });
      if (code === "ESRCH") await operation;
      else await assert.rejects(operation, (error) => error === failure);
      assert.equal(server.listening, false);
      await assert.rejects(access(profile), { code: "ENOENT" });
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await rm(profile, { recursive: true, force: true });
    }
  });
}
