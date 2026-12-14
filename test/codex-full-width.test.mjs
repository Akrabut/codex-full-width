import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { InspectorConnection, isOfficialSignature } from "../src/codex-full-width.mjs";

test("the shared core ignores the retired --watch CLI without spawning processes", () => {
  // The permission boundary makes this safe even if the retired CLI is
  // accidentally restored: it cannot spawn or inspect the installed app.
  const result = spawnSync(process.execPath, [
    Number(process.versions.node.split(".")[0]) >= 23 ? "--permission" : "--experimental-permission",
    `--allow-fs-read=${fileURLToPath(new URL("..", import.meta.url))}`,
    fileURLToPath(new URL("../src/codex-full-width.mjs", import.meta.url)),
    "--watch",
  ], { encoding: "utf8", timeout: 2000 });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
});

test("isOfficialSignature requires a successful OpenAI TeamIdentifier", () => {
  const officialDetails = [
    "Identifier=com.openai.codex",
    "TeamIdentifier=2DC432GLL2",
  ].join("\n");

  assert.equal(isOfficialSignature(0, officialDetails), true);
  assert.equal(isOfficialSignature(1, officialDetails), false);
  assert.equal(
    isOfficialSignature(
      0,
      "Identifier=com.openai.codex\nTeamIdentifier=ATTACKER123",
    ),
    false,
  );
});

test("InspectorConnection evaluates expressions and returns their value", async () => {
  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      queueMicrotask(() => this.onopen());
    }

    send(serialized) {
      const request = JSON.parse(serialized);
      this.request = request;
      queueMicrotask(() => {
        this.onmessage({
          data: JSON.stringify({
            id: request.id,
            result:
              request.method === "Runtime.evaluate"
                ? { result: { value: 49332 } }
                : { identifier: "reload-script" },
          }),
        });
      });
    }

    close() {
      this.onclose?.();
    }
  }

  const connection = new InspectorConnection(
    "ws://127.0.0.1:9229/abc",
    FakeWebSocket,
  );
  await connection.connect();

  const value = await connection.evaluate("process.pid");

  assert.equal(value, 49332);
  assert.equal(connection.socket.request.method, "Runtime.evaluate");
  assert.equal(connection.socket.request.params.expression, "process.pid");
  assert.equal(connection.socket.request.params.awaitPromise, true);
  assert.equal(connection.socket.request.params.returnByValue, true);

  const protocolResult = await connection.send(
    "Page.addScriptToEvaluateOnNewDocument",
    { source: "installStyle()" },
  );
  assert.deepEqual(protocolResult, { identifier: "reload-script" });
  assert.equal(
    connection.socket.request.method,
    "Page.addScriptToEvaluateOnNewDocument",
  );
  assert.equal(connection.socket.request.params.source, "installStyle()");
});

test("InspectorConnection rejects startup if the socket closes before opening", async () => {
  class ClosingSocket {
    constructor() {
      queueMicrotask(() => this.onclose());
    }
    close() {}
  }
  const connection = new InspectorConnection("ws://127.0.0.1:9229/test", ClosingSocket);
  const outcome = await Promise.race([
    connection.connect().then(() => "opened", () => "rejected"),
    new Promise((resolve) => setTimeout(() => resolve("hung"), 30)),
  ]);

  assert.equal(outcome, "rejected");
  await connection.closed;
});

test("InspectorConnection expires an unanswered request and releases pending state", async () => {
  const server = createServer();
  const sockets = new Set();
  server.on("upgrade", (request, socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("data", () => {});
    const accept = createHash("sha1")
      .update(request.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      .digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const connection = new InspectorConnection(
    `ws://127.0.0.1:${server.address().port}/test`,
  );
  try {
    await connection.connect();
    // Only the unanswered request should have a short deadline, not the handshake.
    connection.timeoutMs = 25;
    const error = await Promise.race([
      connection.send("Runtime.getHeapUsage").then(() => null, (error) => error),
      new Promise((resolve) => setTimeout(() => resolve(null), 150)),
    ]);
    assert.equal(error?.code, "cdp-timeout");
    assert.equal(connection.pending.size, 0);
    await connection.closed;
    await assert.rejects(connection.send("Runtime.getHeapUsage"), /closed/);
  } finally {
    connection.close();
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});
