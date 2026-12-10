import { DatabaseSync } from "node:sqlite";
import { Contract, JsonRpcProvider, getAddress } from "ethers";
import { readFileSync } from "node:fs";

export type Config = {
  chainId: number;
  rpcUrl: string;
  escrow: string;
  token: string;
  weth: string;
  deploymentBlock: number;
};

export function readConfig(): Config {
  const c = JSON.parse(
    readFileSync(
      process.env.DEPLOYMENT_FILE || "deployment.local.json",
      "utf8",
    ),
  ) as Config;
  if (
    !Number.isSafeInteger(c.chainId) ||
    !Number.isSafeInteger(c.deploymentBlock) ||
    c.deploymentBlock < 0
  )
    throw new Error("部署配置无效");
  c.escrow = getAddress(c.escrow);
  c.token = getAddress(c.token);
  c.weth = getAddress(c.weth);
  c.rpcUrl = process.env.RPC_URL || c.rpcUrl;
  return c;
}

type BlockRef = { number: number; hash: string; parentHash: string };

type Item = {
  name: string;
  args: Record<string, string>;
  blockNumber: number;
  transactionHash: string;
  logIndex: number;
};

export class Indexer {
  db: DatabaseSync;
  provider: JsonRpcProvider;
  contract: Contract;
  config: Config;
  key: string;
  lastError: string | null = null;
  head: number | null = null;
  running = false;
  constructor(config: Config, dbPath: string) {
    this.config = config;
    this.key = `${config.chainId}:${config.escrow.toLowerCase()}`;
    this.db = new DatabaseSync(dbPath);
    this.db.exec(
      `PRAGMA journal_mode=WAL;
       CREATE TABLE IF NOT EXISTS blocks (
         scope TEXT NOT NULL,
         number INTEGER NOT NULL,
         hash TEXT NOT NULL,
         PRIMARY KEY(scope,number)
       );
       CREATE TABLE IF NOT EXISTS events (
         scope TEXT NOT NULL,
         block_number INTEGER NOT NULL,
         tx_hash TEXT NOT NULL,
         log_index INTEGER NOT NULL,
         name TEXT NOT NULL,
         args TEXT NOT NULL,
         PRIMARY KEY(scope,tx_hash,log_index)
       );
       CREATE INDEX IF NOT EXISTS events_order ON events(scope,block_number,log_index);`,
    );
    this.provider = new JsonRpcProvider(config.rpcUrl, undefined, {
      cacheTimeout: -1,
    });
    const artifact = JSON.parse(
      readFileSync(
        "artifacts/contracts/BountyEscrow.sol/BountyEscrow.json",
        "utf8",
      ),
    );
    this.contract = new Contract(config.escrow, artifact.abi, this.provider);
  }

  cursor(): number {
    const row = this.db
      .prepare("SELECT MAX(number) AS n FROM blocks WHERE scope=?")
      .get(this.key);
    return row?.n == null ? this.config.deploymentBlock - 1 : Number(row.n);
  }

  async sync() {
    if (this.running) return;
    this.running = true;
    try {
      const network = await this.provider.getNetwork();
      if (network.chainId !== BigInt(this.config.chainId))
        throw new Error("RPC 链 ID 与配置不一致");
      const head = await this.provider.getBlockNumber();
      this.head = head;
      if (head < this.config.deploymentBlock)
        throw new Error("链头尚未到达部署区块");
      if ((await this.provider.getCode(this.config.escrow, head)) === "0x")
        throw new Error("目标链上未找到悬赏合约，请重新部署并更新配置");
      const confirmationCount = Number(process.env.INDEX_CONFIRMATIONS || 0);
      if (!Number.isSafeInteger(confirmationCount) || confirmationCount < 0)
        throw new Error("确认数配置无效");
      const safeHead = head - confirmationCount;
      let cursor = this.cursor();
      while (cursor >= this.config.deploymentBlock) {
        const stored = this.db
          .prepare("SELECT hash FROM blocks WHERE scope=? AND number=?")
          .get(this.key, cursor);
        const block =
          cursor <= head ? await this.provider.getBlock(cursor) : null;
        if (block && stored?.hash === block.hash) break;
        cursor--;
      }
      if (cursor < this.cursor()) {
        this.db.exec("BEGIN IMMEDIATE");
        try {
          this.db
            .prepare("DELETE FROM events WHERE scope=? AND block_number>?")
            .run(this.key, cursor);
          this.db
            .prepare("DELETE FROM blocks WHERE scope=? AND number>?")
            .run(this.key, cursor);
          this.db.exec("COMMIT");
        } catch (e) {
          this.db.exec("ROLLBACK");
          throw e;
        }
      }

      const end = Math.min(safeHead, cursor + 200);
      if (end >= Math.max(cursor + 1, this.config.deploymentBlock)) {
        const start = Math.max(cursor + 1, this.config.deploymentBlock);
        const logs = await this.provider.getLogs({
          address: this.config.escrow,
          fromBlock: start,
          toBlock: end,
        });
        // 批量读取区块（50 个/请求）；批量不可用时退回逐块读取，避免整轮同步失败。
        const blocks: BlockRef[] = [];
        for (let from = start; from <= end; from += 50) {
          const to = Math.min(from + 49, end);
          let batch: BlockRef[] | null = null;
          try {
            batch = await this.readBlockBatch(from, to);
          } catch {
            batch = null;
          }
          if (!batch) {
            batch = [];
            for (let n = from; n <= to; n++) {
              const b = await this.provider.getBlock(n);
              if (!b || !b.hash) throw new Error(`无法读取区块 ${n}`);
              batch.push({
                number: b.number,
                hash: b.hash,
                parentHash: b.parentHash,
              });
            }
          }
          blocks.push(...batch);
        }
        for (let i = 1; i < blocks.length; i++)
          if (blocks[i].parentHash !== blocks[i - 1].hash)
            throw new Error("扫描期间发生链重组");
        if (cursor >= this.config.deploymentBlock) {
          const prior = this.db
            .prepare("SELECT hash FROM blocks WHERE scope=? AND number=?")
            .get(this.key, cursor);
          if (blocks[0].parentHash !== prior?.hash)
            throw new Error("扫描期间发生链重组");
        }
        const fresh = await this.provider.send("eth_getBlockByNumber", [
          "0x" + end.toString(16),
          false,
        ]);
        if (!fresh || fresh.hash !== blocks.at(-1)?.hash)
          throw new Error("扫描期间发生链重组");
        const hashByNumber = new Map(blocks.map((b) => [b.number, b.hash]));
        for (const log of logs)
          if (hashByNumber.get(log.blockNumber) !== log.blockHash)
            throw new Error("日志区块与扫描区块不一致");

        this.db.exec("BEGIN IMMEDIATE");
        try {
          const addBlock = this.db.prepare(
            "INSERT INTO blocks(scope,number,hash) VALUES(?,?,?)",
          );
          const addEvent = this.db.prepare(
            "INSERT OR IGNORE INTO events(scope,block_number,tx_hash,log_index,name,args) VALUES(?,?,?,?,?,?)",
          );
          for (const block of blocks)
            addBlock.run(this.key, block.number, block.hash!);
          for (const log of logs) {
            const parsed = this.contract.interface.parseLog(log);
            if (!parsed) continue;
            const args: Record<string, string> = {};
            parsed.fragment.inputs.forEach((input, i) => {
              args[input.name] = String(parsed.args[i]);
            });
            addEvent.run(
              this.key,
              log.blockNumber,
              log.transactionHash,
              log.index,
              parsed.name,
              JSON.stringify(args),
            );
          }
          this.db.exec("COMMIT");
        } catch (e) {
          this.db.exec("ROLLBACK");
          throw e;
        }
      }

      this.lastError = null;
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e);
      this.head = null;
    } finally {
      this.running = false;
    }
  }

  // 单次批量拉取区块头；任何格式异常都抛错，由调用方退回逐块读取。
  private async readBlockBatch(from: number, to: number): Promise<BlockRef[]> {
    const reqs = [];
    for (let n = from; n <= to; n++)
      reqs.push({
        jsonrpc: "2.0",
        method: "eth_getBlockByNumber",
        params: ["0x" + n.toString(16), false],
        id: n,
      });
    const res = await fetch(this.config.rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(reqs),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`批量读取区块失败：HTTP ${res.status}`);
    const payload = (await res.json()) as unknown;
    if (!Array.isArray(payload) || payload.length !== reqs.length)
      throw new Error("批量读取区块响应格式异常");
    const items = payload.map((item: any) => {
      if (!item?.result?.hash) throw new Error(`无法读取区块 ${item?.id}`);
      return {
        number: parseInt(item.result.number, 16),
        hash: String(item.result.hash),
        parentHash: String(item.result.parentHash),
      };
    });
    // JSON-RPC 批量响应的顺序不保证与请求一致，按区块号排序后再校验父哈希链。
    items.sort((a, b) => a.number - b.number);
    return items;
  }

  health() {
    const cursor = this.cursor();
    return {
      ok: this.lastError === null && this.head !== null,
      error: this.lastError,
      chainId: this.config.chainId,
      contract: this.config.escrow,
      cursor,
      head: this.head,
      lag: this.head === null ? null : Math.max(0, this.head - cursor),
    };
  }

  events(): Item[] {
    return this.db
      .prepare(
        "SELECT name,args,block_number,tx_hash,log_index FROM events WHERE scope=? ORDER BY block_number,log_index",
      )
      .all(this.key)
      .map((row) => ({
        name: String(row.name),
        args: JSON.parse(String(row.args)),
        blockNumber: Number(row.block_number),
        transactionHash: String(row.tx_hash),
        logIndex: Number(row.log_index),
      }));
  }

  snapshot() {
    const bounties = new Map<string, any>();
    for (const event of this.events()) {
      const a = event.args;
      const id = a.id;
      if (event.name === "BountyCreated") {
        bounties.set(id, {
          id,
          creator: a.creator,
          reviewer: a.reviewer,
          token: a.token,
          submitDeadline: a.submitDeadline,
          reviewDeadline: a.reviewDeadline,
          issueUrl: a.issueUrl,
          acceptanceCriteria: a.acceptanceCriteria,
          status: "Pending",
          poolTotal: a.amount,
          winner: null,
          contributions: {
            [a.creator.toLowerCase()]: {
              address: a.creator,
              amount: a.amount,
              refunded: "0",
            },
          },
          submissions: {},
          history: [],
        });
        continue;
      }
      const b = bounties.get(id);
      if (!b) continue;
      if (event.name === "ReviewAccepted") b.status = "Open";
      if (event.name === "BountyCancelled" || event.name === "RefundStarted") {
        b.status = "Refunding";
        b.refundableRemaining = b.poolTotal;
      }
      if (event.name === "Contributed") {
        const k = a.contributor.toLowerCase();
        const old = b.contributions[k] || {
          address: a.contributor,
          amount: "0",
          refunded: "0",
        };
        old.amount = String(BigInt(old.amount) + BigInt(a.amount));
        b.contributions[k] = old;
        b.poolTotal = String(BigInt(b.poolTotal) + BigInt(a.amount));
      }
      if (event.name === "SolutionSubmitted") {
        b.submissions[a.developer.toLowerCase()] = {
          developer: a.developer,
          prUrl: a.prUrl,
        };
        b.history.push({ ...event });
      }
      if (event.name === "WinnerSelected") {
        b.status = "Selected";
        b.winner = a.winner;
        b.firstTranche = String(BigInt(b.poolTotal) / 2n);
        b.released = "0";
        b.challengeVotes = "0";
      }
      if (event.name === "RewardClaimed") {
        b.released = String(BigInt(b.released || "0") + BigInt(a.amount));
        if (b.released === b.poolTotal) b.status = "Paid";
      }
      if (event.name === "ChallengeVoted") {
        b.challengeVotes = String(
          BigInt(b.challengeVotes || "0") + BigInt(a.votes),
        );
      }
      if (event.name === "WinnerChallenged") {
        b.status = "Challenged";
        b.refundableRemaining = String(
          BigInt(b.poolTotal) - BigInt(b.firstTranche),
        );
      }
      if (event.name === "ChallengeClaimed") {
        const c = b.contributions[a.contributor.toLowerCase()];
        if (c) c.refunded = String(BigInt(c.refunded) + BigInt(a.amount));
        b.refundableRemaining = String(
          BigInt(b.refundableRemaining) - BigInt(a.amount),
        );
        if (b.refundableRemaining === "0") b.status = "Refunded";
      }
      if (event.name === "RefundClaimed") {
        const c = b.contributions[a.contributor.toLowerCase()];
        if (c) c.refunded = String(BigInt(c.refunded) + BigInt(a.amount));
        b.refundableRemaining = String(
          BigInt(b.refundableRemaining) - BigInt(a.amount),
        );
        if (b.refundableRemaining === "0") b.status = "Refunded";
      }
    }
    return [...bounties.values()].reverse();
  }

  close() {
    this.provider.destroy();
    this.db.close();
  }
}
