import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";

async function port() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const n = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return n;
}

async function wait(url) {
  for (let i = 0; i < 80; i++) {
    try {
      return await fetch(url);
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error("API 未启动");
}

test("API 参数、空结果、健康和 RPC 故障", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bounty-api-"));
  const conf = JSON.parse(readFileSync("deployment.local.json", "utf8"));
  const file = join(dir, "deployment.json");
  writeFileSync(file, JSON.stringify(conf));
  async function run(rpc) {
    const n = await port();
    const child = spawn(process.execPath, ["backend/dist/index.js"], {
      env: {
        ...process.env,
        PORT: String(n),
        DEPLOYMENT_FILE: file,
        SQLITE_PATH: join(dir, `data-${n}.sqlite`),
        RPC_URL: rpc,
      },
      stdio: "ignore",
    });
    const base = `http://127.0.0.1:${n}`;
    await wait(base + "/api/health");
    return { child, base };
  }

  let online, offline;
  try {
    online = await run(conf.rpcUrl);
    let res = await fetch(online.base + "/api/health");
    assert.equal(res.status, 200);
    assert.equal((await res.json()).ok, true);
    res = await fetch(online.base + "/api/bounties?page=1&limit=10");
    assert.equal(res.status, 200);
    assert.ok(Array.isArray((await res.json()).items));
    for (const suffix of ["?page=0", "?limit=101", "?status=wat", "?chainId=1"])
      assert.equal(
        (await fetch(online.base + "/api/bounties" + suffix)).status,
        400,
      );
    for (const suffix of [
      "?status=Paid,Refunded",
      "?account=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
      "?account=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266&status=Paid",
    ])
      assert.equal(
        (await fetch(online.base + "/api/bounties" + suffix)).status,
        200,
      );
    for (const suffix of ["?status=Paid,wat", "?account=0x123", "?account=zzz"])
      assert.equal(
        (await fetch(online.base + "/api/bounties" + suffix)).status,
        400,
      );

    const rpcHeaders = {
      "Content-Type": "application/json",
      Origin: "http://127.0.0.1:5173",
    };
    res = await fetch(online.base + "/api/rpc", {
      method: "OPTIONS",
      headers: {
        Origin: "http://127.0.0.1:5173",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type",
      },
    });
    assert.equal(res.status, 204);

    res = await fetch(online.base + "/api/rpc", {
      method: "POST",
      headers: rpcHeaders,
      body: JSON.stringify([
        { jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] },
        { jsonrpc: "2.0", id: 2, method: "eth_blockNumber", params: [] },
      ]),
    });
    assert.equal(res.status, 200);
    const batch = await res.json();
    assert.equal(batch[0].result, "0x7a69");
    assert.ok(batch[1].result);

    res = await fetch(online.base + "/api/rpc", {
      method: "POST",
      headers: rpcHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "eth_sendRawTransaction",
        params: ["0x"],
      }),
    });
    assert.equal(res.status, 400);
    assert.equal((await fetch(online.base + "/api/bounties/0")).status, 400);
    assert.equal(
      (await fetch(online.base + "/api/bounties/999999")).status,
      404,
    );

    offline = await run("http://127.0.0.1:1");
    res = await fetch(offline.base + "/api/health");
    assert.equal(res.status, 503);
    assert.equal((await res.json()).ok, false);
    assert.equal((await fetch(offline.base + "/api/bounties")).status, 503);
  } finally {
    for (const p of [online, offline])
      if (p) {
        p.child.kill();
        await new Promise((resolve) => p.child.once("exit", resolve));
      }

    for (const name of readdirSync(dir))
      try {
        rmSync(join(dir, name));
      } catch {}
    try {
      rmSync(dir);
    } catch {}
  }
});
