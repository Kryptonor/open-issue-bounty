import express from "express";
import { Indexer, readConfig } from "./indexer.js";

const app = express();
const config = readConfig();
const indexer = new Indexer(
  config,
  process.env.SQLITE_PATH || "bounty-index.sqlite",
);
const allowedOrigin = process.env.FRONTEND_ORIGIN || "http://127.0.0.1:5173";

// 简单令牌桶：单 IP 10 秒内最多 300 次，避免只读代理被当作免费 RPC 中转刷额度。
const rpcHits = new Map<string, { count: number; resetAt: number }>();
function rpcLimited(ip: string) {
  const now = Date.now();
  if (rpcHits.size > 1000) {
    for (const [key, entry] of rpcHits) if (entry.resetAt <= now) rpcHits.delete(key);
  }
  const entry = rpcHits.get(ip);
  if (!entry || entry.resetAt <= now) {
    rpcHits.set(ip, { count: 1, resetAt: now + 10_000 });
    return false;
  }
  entry.count++;
  return entry.count > 300;
}

app.use((req, res, next) => {
  if (req.headers.origin === allowedOrigin) {
    res.header("Access-Control-Allow-Origin", allowedOrigin);
    res.header("Vary", "Origin");
    res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.header("Access-Control-Allow-Headers", "Content-Type");
  }
  if (req.method === "OPTIONS") {
    res.sendStatus(req.headers.origin === allowedOrigin ? 204 : 403);
    return;
  }
  next();
});

// 浏览器只读 RPC 代理：交易仍仅由钱包签名和发送。
app.post("/api/rpc", express.json({ limit: "64kb" }), async (req, res) => {
  if (rpcLimited(req.ip || "unknown")) {
    res.status(429).json({ error: "请求过于频繁" });
    return;
  }
  const allowed = new Set([
    "eth_chainId",
    "eth_blockNumber",
    "eth_getBlockByNumber",
    "eth_getBalance",
    "eth_call",
    "eth_getCode",
  ]);
  const input = Array.isArray(req.body) ? req.body : [req.body];
  if (
    input.length === 0 ||
    input.length > 20 ||
    input.some(
      (x: any) =>
        !x ||
        x.jsonrpc !== "2.0" ||
        !allowed.has(x.method) ||
        !Array.isArray(x.params) ||
        !(
          typeof x.id === "number" ||
          typeof x.id === "string" ||
          x.id === null
        ),
    )
  ) {
    res.status(400).json({ error: "不支持的 RPC 请求" });
    return;
  }
  const replies = await Promise.all(
    input.map(async (request: any) => {
      try {
        return {
          jsonrpc: "2.0",
          id: request.id,
          result: await indexer.provider.send(request.method, request.params),
        };
      } catch {
        return {
          jsonrpc: "2.0",
          id: request.id,
          error: { code: -32000, message: "上游只读 RPC 查询失败" },
        };
      }
    }),
  );
  res.json(Array.isArray(req.body) ? replies : replies[0]);
});

app.get("/api/health", (_req, res) => {
  const health = indexer.health();
  res.status(health.ok ? 200 : 503).json(health);
});

app.use("/api/bounties", (_req, res, next) => {
  if (!indexer.health().ok) {
    res.status(503).json({ error: "索引暂不可用", sync: indexer.health() });
    return;
  }
  next();
});

const statuses = new Set([
  "Pending",
  "Open",
  "Selected",
  "Paid",
  "Refunding",
  "Refunded",
  "Challenged",
]);
function page(value: unknown, fallback: number, max: number): number | null {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n <= max ? n : null;
}

function checkScope(req: express.Request, res: express.Response): boolean {
  if (
    req.query.chainId !== undefined &&
    String(req.query.chainId) !== String(config.chainId)
  ) {
    res.status(400).json({ error: "chainId 与配置不匹配" });
    return false;
  }
  if (
    req.query.contract !== undefined &&
    String(req.query.contract).toLowerCase() !== config.escrow.toLowerCase()
  ) {
    res.status(400).json({ error: "contract 与配置不匹配" });
    return false;
  }
  return true;
}

app.get("/api/bounties", (req, res) => {
  if (!checkScope(req, res)) return;
  const p = page(req.query.page, 1, 1000000),
    limit = page(req.query.limit, 20, 100);
  const status = req.query.status;
  const wanted =
    status === undefined
      ? null
      : typeof status === "string"
        ? status.split(",")
        : [];
  if (
    !p ||
    !limit ||
    (wanted !== null && wanted.some((s) => !statuses.has(s)))
  ) {
    res.status(400).json({ error: "分页或状态参数无效" });
    return;
  }
  const account = req.query.account;
  let accountFilter: string | null = null;
  if (account !== undefined) {
    if (typeof account !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(account)) {
      res.status(400).json({ error: "账户地址无效" });
      return;
    }
    accountFilter = account.toLowerCase();
  }
  const rows = indexer.snapshot().filter((b) => {
    if (wanted !== null && !wanted.includes(b.status)) return false;
    if (accountFilter !== null) {
      const involved =
        b.creator.toLowerCase() === accountFilter ||
        b.reviewer.toLowerCase() === accountFilter ||
        (b.winner && b.winner.toLowerCase() === accountFilter) ||
        Object.keys(b.contributions).includes(accountFilter) ||
        Object.keys(b.submissions).includes(accountFilter);
      if (!involved) return false;
    }
    return true;
  });
  res.json({
    items: rows
      .slice((p - 1) * limit, p * limit)
      .map(({ contributions, submissions, history, ...b }) => b),
    page: p,
    limit,
    total: rows.length,
    sync: indexer.health(),
  });
});

app.get(["/api/bounties/:id", "/api/bounties/:id/:section"], (req, res) => {
  if (!checkScope(req, res)) return;
  const id = String(req.params.id);
  if (!/^[1-9]\d*$/.test(id)) {
    res.status(400).json({ error: "悬赏编号无效" });
    return;
  }
  const b = indexer.snapshot().find((row) => row.id === id);
  if (!b) {
    res.status(404).json({ error: "悬赏不存在" });
    return;
  }
  const section = (req.params as { section?: string }).section;
  if (section === "contributions") {
    res.json({ items: Object.values(b.contributions), sync: indexer.health() });
    return;
  }
  if (section === "submissions") {
    res.json({
      items: Object.values(b.submissions),
      history: b.history,
      sync: indexer.health(),
    });
    return;
  }
  if (section) {
    res.status(404).json({ error: "接口不存在" });
    return;
  }
  const { contributions, submissions, history, ...detail } = b;
  res.json({ ...detail, sync: indexer.health() });
});

app.use((_req, res) => res.status(404).json({ error: "接口不存在" }));
app.use(
  (
    err: Error,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    console.error(err);
    res.status(500).json({ error: "服务或数据库错误" });
  },
);

const port = Number(process.env.PORT || 3001);
await indexer.sync();
const timer = setInterval(() => void indexer.sync(), 2000);
const server = app.listen(port, process.env.HOST || "127.0.0.1", () =>
  console.log(`API: http://127.0.0.1:${port}`),
);
function shutdown() {
  clearInterval(timer);
  server.close(() => {
    indexer.close();
    process.exit(0);
  });
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
