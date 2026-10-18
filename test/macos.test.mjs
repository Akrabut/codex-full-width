import assert from "node:assert/strict";
import { createServer } from "node:net";
import test from "node:test";
import { requireMacOS } from "./helpers/prerequisites.mjs";
import { portOwnedByPid } from "../src/cdp-launcher.mjs";

requireMacOS("npm run test:macos");

test("portOwnedByPid recognizes an exact loopback listener", async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    assert.equal(await portOwnedByPid(process.pid, port), true);
    assert.equal(await portOwnedByPid(process.pid + 1_000_000, port), false);
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
