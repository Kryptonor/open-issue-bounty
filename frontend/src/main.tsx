import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  BrowserProvider,
  JsonRpcProvider,
  Contract,
  formatEther,
  getAddress,
  parseEther,
} from "ethers";
import escrowArtifact from "./abi/BountyEscrow.json";
import tokenArtifact from "./abi/TestToken.json";
import wethArtifact from "./abi/WrappedEther.json";
import { errorText, observeWallet, selectWalletAccounts, walletChainId } from "./wallet-errors.mjs";
import "./style.css";

type Config = {
  chainId: number;
  rpcUrl: string;
  token: string;
  weth: string;
  escrow: string;
  deploymentBlock: number;
  apiBaseUrl?: string;
};

type Ethereum = {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  on: (event: string, handler: (...args: any[]) => void) => void;
  removeListener: (event: string, handler: (...args: any[]) => void) => void;
};

declare global {
  interface Window {
    ethereum?: Ethereum;
  }
}

type Row = {
  id: string;
  issueUrl: string;
  acceptanceCriteria: string;
  poolTotal: string;
  token: string;
  status: string;
  submitDeadline: string;
  reviewDeadline: string;
  creator: string;
  reviewer: string;
  winner: string | null;
};

const labels: Record<string, string> = {
  Pending: "等待审核人",
  Open: "进行中",
  Selected: "等待领取",
  Paid: "已发放",
  Refunding: "退款中",
  Refunded: "已退款",
  Challenged: "争议中",
};

const stateNames = [
  "Pending",
  "Open",
  "Selected",
  "Paid",
  "Refunding",
  "Refunded",
  "Challenged",
];

function phase(status: string, submit: number, review: number, now: number) {
  if (now && status === "Pending" && now >= submit) return "等待取消";
  if (now && status === "Open" && now >= review) return "等待开启退款";
  if (now && status === "Open" && now >= submit) return "审核中";
  return labels[status] || status;
}

const short = (s: string) => (s ? `${s.slice(0, 6)}…${s.slice(-4)}` : "—");
const date = (s: string | number) =>
  new Date(Number(s) * 1000).toLocaleString("zh-CN", { timeZoneName: "short" });
const shortDate = (s: string | number) =>
  new Date(Number(s) * 1000).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
const bytes = (s: string) => new TextEncoder().encode(s).length;

function validGithub(url: string, kind: "issues" | "pull") {
  try {
    const u = new URL(url);
    return (
      u.protocol === "https:" &&
      u.hostname.toLowerCase() === "github.com" &&
      new RegExp(`^/[^/]+/[^/]+/${kind}/[1-9][0-9]*/?$`).test(u.pathname) &&
      !u.search &&
      !u.hash
    );
  } catch {
    return false;
  }
}

// 只校验 40 位十六进制，再统一归一化成 checksum 地址；
// ethers 的 isAddress 对混合大小写会严格校验，粘贴地址时极易误判为无效。
function normalizeAddress(value: string): string | null {
  const raw = value.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(raw) || /^0x0{40}$/i.test(raw)) return null;
  try {
    return getAddress(raw.toLowerCase());
  } catch {
    return null;
  }
}

function remaining(deadline: number, now: number) {
  if (!now) return "—";
  const s = deadline - now;
  if (s <= 0) return "已截止";
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return `${d} 天 ${h} 小时`;
  if (h) return `${h} 小时 ${m} 分`;
  return `${m} 分`;
}

const statusTone: Record<string, string> = {
  Pending: "amber",
  Open: "mint",
  Selected: "blue",
  Paid: "slate",
  Refunding: "rose",
  Refunded: "slate",
  Challenged: "rose",
};

const repoOf = (url: string) =>
  url.replace(/^https:\/\/github\.com\//, "").replace(/\/$/, "") || url;

function App() {
  const [page, setPage] = useState(1),
    [total, setTotal] = useState(0),
    [scope, setScope] = useState<"active" | "settled" | "all">("active"),
    [onlyMine, setOnlyMine] = useState(false);
  const [cfg, setCfg] = useState<Config | null>(null),
    [account, setAccount] = useState(""),
    [chain, setChain] = useState<number | null>(null),
    [rows, setRows] = useState<Row[]>([]),
    [sync, setSync] = useState<any>(null),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [view, setView] = useState<"list" | "create" | "asset" | "detail">("list"),
    [selected, setSelected] = useState(""),
    [detail, setDetail] = useState<any>(null),
    [submissions, setSubmissions] = useState<any[]>([]),
    [history, setHistory] = useState<any[]>([]),
    [contributions, setContributions] = useState<any[]>([]),
    [clock, setClock] = useState(0),
    [balances, setBalances] = useState({ eth: "0", token: "0", weth: "0" });
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    try {
      return localStorage.getItem("theme") === "dark" ? "dark" : "light";
    } catch {
      return "light";
    }
  });

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem("theme", theme);
    } catch {
      /* 隐私模式下忽略 */
    }
  }, [theme]);

  const [issue, setIssue] = useState(""),
    [criteria, setCriteria] = useState(""),
    [reviewer, setReviewer] = useState(""),
    [token, setToken] = useState("token"),
    [amount, setAmount] = useState(""),
    [submit, setSubmit] = useState(""),
    [review, setReview] = useState(""),
    [pr, setPr] = useState(""),
    [winner, setWinner] = useState(""),
    [proof, setProof] = useState(""),
    [fundAmount, setFundAmount] = useState(""),
    [assetAmount, setAssetAmount] = useState("");

  const selectedRef = useRef("");
  const accountRef = useRef("");
  const accountRequestRef = useRef(false);
  const [accountRequestPending, setAccountRequestPending] = useState(false);
  selectedRef.current = view === "detail" ? selected : "";
  accountRef.current = account;

  // 只读 RPC 连接按配置复用，卸载时销毁，避免每次轮询新建连接。
  const rpcRef = useRef<{ url: string; provider: JsonRpcProvider } | null>(null);
  const rpcProvider = () => {
    if (!cfg) throw new Error("缺少部署配置");
    if (!rpcRef.current || rpcRef.current.url !== cfg.rpcUrl) {
      rpcRef.current?.provider.destroy();
      rpcRef.current = {
        url: cfg.rpcUrl,
        provider: new JsonRpcProvider(
          /^https?:\/\//i.test(cfg.rpcUrl) ? cfg.rpcUrl : window.location.origin + cfg.rpcUrl,
          undefined,
          { cacheTimeout: -1 },
        ),
      };
    }
    return rpcRef.current.provider;
  };
  useEffect(() => () => rpcRef.current?.provider.destroy(), []);

  const wrong = cfg && chain !== null && chain !== cfg.chainId;

  const provider = () => {
    if (!window.ethereum)
      throw new Error("未发现钱包，请安装并解锁 EVM 浏览器钱包。");
    return new BrowserProvider(window.ethereum as any);
  };

  const scopeFilter =
    scope === "active"
      ? "Pending,Open,Refunding,Selected,Challenged"
      : scope === "settled"
        ? "Paid,Refunded"
        : "";
  const loadList = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      params.set("limit", "20");
      params.set("page", String(page));
      if (scopeFilter) params.set("status", scopeFilter);
      if (onlyMine && account) params.set("account", account);
      const res = await fetch(
        `${cfg?.apiBaseUrl || ""}/api/bounties?${params.toString()}`,
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "索引服务不可用");
      setRows(json.items);
      setTotal(json.total);
      setSync(json.sync);
    } catch (e) {
      setSync({ ok: false, error: errorText(e) });
    }
  }, [cfg, page, scopeFilter, onlyMine, account]);

  const refresh = useCallback(
    async (id?: string) => {
      if (!cfg) return;
      try {
        const rpc = rpcProvider();
        const latest = await rpc.getBlock("latest");
        if (latest) setClock(latest.timestamp);
        if (account) {
          const [eth, t, w] = await Promise.all([
            rpc.getBalance(account),
            new Contract(cfg.token, tokenArtifact, rpc).balanceOf(account),
            new Contract(cfg.weth, wethArtifact, rpc).balanceOf(account),
          ]);
          if (accountRef.current === account)
            setBalances({
              eth: formatEther(eth),
              token: formatEther(t),
              weth: formatEther(w),
            });
        }

        if (id) {
          const contract = new Contract(cfg.escrow, escrowArtifact, rpc);
          const b = await contract.getBounty(BigInt(id));
          const own = account
            ? await contract.getContribution(BigInt(id), account)
            : 0n;
          if (selectedRef.current === id && accountRef.current === account)
            setDetail({
              creator: b.creator,
              reviewer: b.reviewer,
              token: b.token,
              submitDeadline: Number(b.submitDeadline),
              reviewDeadline: Number(b.reviewDeadline),
              status: Number(b.status),
              poolTotal: b.poolTotal,
              winner: b.winner,
              issueUrl: b.issueUrl,
              acceptanceCriteria: b.acceptanceCriteria,
              confirmedAt: Number(b.confirmedAt),
              firstTranche: b.firstTranche,
              released: b.released,
              challengeVotes: b.challengeVotes,
              observationPeriod: Number(await contract.observationPeriod()),
              own,
            });
        }
      } catch (e) {
        if (!id || selectedRef.current === id) setError(errorText(e));
      }
    },
    [cfg, account],
  );

  useEffect(() => {
    fetch("/deployment.json")
      .then((r) => {
        if (!r.ok) throw new Error("尚未运行本地部署脚本");
        return r.json();
      })
      .then(setCfg)
      .catch((e) => setError(errorText(e)));
  }, []);

  useEffect(() => {
    void loadList();
    const t = setInterval(() => void loadList(), 4000);
    return () => clearInterval(t);
  }, [loadList]);

  useEffect(() => {
    const wallet = window.ethereum;
    if (!wallet) return;
    const updateAccounts = (accounts: unknown) => {
      const next = Array.isArray(accounts) && typeof accounts[0] === "string" ? accounts[0] : "";
      accountRef.current = next;
      setAccount(next);
      setBalances({ eth: "0", token: "0", weth: "0" });
      setDetail(null);
      // 账户切换后清空所有表单输入，避免跨账户残留
      setIssue("");
      setCriteria("");
      setReviewer("");
      setToken("token");
      setAmount("");
      setFundAmount("");
      setSubmit("");
      setReview("");
      setPr("");
      setWinner("");
      setProof("");
      setAssetAmount("");
    };
    const updateChain = (value: unknown) => {
      setChain(walletChainId(value));
      setDetail(null);
    };
    return observeWallet(wallet, {
      accounts: updateAccounts,
      chain: updateChain,
      disconnect: () => setError("钱包连接已断开，请重新连接。"),
      error: (error: unknown) => setError(errorText(error)),
    });
  }, []);

  useEffect(() => {
    if (!cfg) return;
    void refresh(view === "detail" ? selected : undefined);
    const t = setInterval(
      () => void refresh(view === "detail" ? selected : undefined),
      12000,
    );
    return () => clearInterval(t);
  }, [cfg, account, view, selected, wrong, refresh]);

  useEffect(() => {
    if (view !== "detail" || !selected) return;
    let active = true;
    Promise.all([
      fetch(
        `${cfg?.apiBaseUrl || ""}/api/bounties/${selected}/submissions`,
      ).then((r) => (r.ok ? r.json() : { items: [] })),
      fetch(
        `${cfg?.apiBaseUrl || ""}/api/bounties/${selected}/contributions`,
      ).then((r) => (r.ok ? r.json() : { items: [] })),
    ])
      .then(([s, c]) => {
        if (active) {
          setSubmissions(s.items);
          setHistory(s.history || []);
          setContributions(c.items);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [view, selected, rows, cfg]);

  async function selectAccount() {
    if (accountRequestRef.current) return;
    accountRequestRef.current = true;
    setAccountRequestPending(true);
    try {
      setError("");
      if (!window.ethereum) throw new Error("未发现钱包，请安装并解锁 EVM 浏览器钱包。");
      const accounts = await selectWalletAccounts(window.ethereum);
      const next = Array.isArray(accounts) && typeof accounts[0] === "string" ? accounts[0] : "";
      accountRef.current = next;
      setAccount(next);
      setBalances({ eth: "0", token: "0", weth: "0" });
      setDetail(null);
      setNotice(next ? "已更新网站可使用的钱包账户，请核对右上角地址。" : "钱包未向网站提供账户，请在钱包中连接目标账户。");
    } catch (e) {
      setError(errorText(e));
    } finally {
      accountRequestRef.current = false;
      setAccountRequestPending(false);
    }
  }

  async function switchChain() {
    try {
      if (!cfg || !window.ethereum) return;
      await window.ethereum.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: "0x" + cfg.chainId.toString(16) }],
      });
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function transaction(
    label: string,
    task: (signer: any, p: BrowserProvider) => Promise<any>,
  ) {
    try {
      setBusy(true);
      setError("");
      setNotice("等待钱包确认…");
      if (!cfg || !account) throw new Error("请先连接钱包。");
      const p = provider();
      const n = await p.getNetwork();
      if (Number(n.chainId) !== cfg.chainId)
        throw new Error("钱包网络不匹配，请切换网络。");
      const signer = await p.getSigner();
      if ((await signer.getAddress()).toLowerCase() !== account.toLowerCase())
        throw new Error("钱包账户已变化，请重试。");

      const tx = await task(signer, p);
      setNotice(`${label}已提交：${tx.hash}，等待确认…`);
      const receipt = await tx.wait();
      if (!receipt || receipt.status !== 1) throw new Error("交易执行失败");
      setNotice(`${label}已确认：${tx.hash}。索引可能稍有延迟。`);
      await refresh(view === "detail" ? selected : undefined);
      await loadList();
    } catch (e) {
      setError(errorText(e));
      setNotice("");
    } finally {
      setBusy(false);
    }
  }

  async function approveIfNeeded(asset: string, value: bigint, signer: any) {
    if (!cfg) throw new Error("缺少部署配置");
    const c = new Contract(asset, tokenArtifact, signer);
    if ((await c.balanceOf(account)) < value)
      throw new Error("测试资产余额不足。");
    if ((await c.allowance(account, cfg.escrow)) < value) {
      setNotice("等待钱包确认代币授权…");
      const tx = await c.approve(cfg.escrow, value);
      setNotice(`授权已提交：${tx.hash}，等待确认…`);
      const receipt = await tx.wait();
      if (!receipt || receipt.status !== 1) throw new Error("授权交易失败");
      setNotice("授权已确认，等待钱包确认下一笔交易…");
    }
  }

  function create(e: React.FormEvent) {
    e.preventDefault();
    if (!cfg) return;
    try {
      if (!validGithub(issue, "issues"))
        throw new Error("请输入有效的 GitHub Issue 链接。");
      if (bytes(issue) > 512 || bytes(criteria) > 1024)
        throw new Error("输入文字超过字节限制。");
      const reviewerAddress = normalizeAddress(reviewer);
      if (!reviewerAddress)
        throw new Error("审核人地址无效，请填写 0x 开头的 40 位十六进制地址。");
      if (account && same(reviewerAddress, account))
        throw new Error("审核人不能是发起人本人。");
      const a = parseEther(amount);
      if (a <= 0n) throw new Error("首笔金额必须大于零。");
      const s = Math.floor(new Date(submit).getTime() / 1000),
        r = Math.floor(new Date(review).getTime() / 1000);
      if (!Number.isFinite(s) || !Number.isFinite(r) || s <= clock || r <= s)
        throw new Error(
          "请设置晚于链上时间的提交截止时间及更晚的审核截止时间。",
        );

      const asset = token === "token" ? cfg.token : cfg.weth;
      void transaction("创建悬赏", async (signer) => {
        await approveIfNeeded(asset, a, signer);
        return new Contract(cfg.escrow, escrowArtifact, signer).createBounty(
          issue,
          criteria,
          reviewerAddress,
          asset,
          s,
          r,
          a,
        );
      });
    } catch (e) {
      setError(errorText(e));
    }
  }

  function call(method: string, args: unknown[] = [], label = method) {
    if (!cfg) return;
    void transaction(label, async (signer) =>
      new Contract(cfg.escrow, escrowArtifact, signer)[method](
        BigInt(selected),
        ...args,
      ),
    );
  }

  function fund() {
    if (!cfg || !detail) return;
    try {
      const value = parseEther(fundAmount);
      if (value <= 0n) throw new Error("金额必须大于零。");
      void transaction("追加出资", async (signer) => {
        await approveIfNeeded(detail.token, value, signer);
        return new Contract(cfg.escrow, escrowArtifact, signer).contribute(
          BigInt(selected),
          value,
        );
      });
    } catch (e) {
      setError(errorText(e));
    }
  }

  function submitPr() {
    if (!validGithub(pr, "pull") || bytes(pr) > 512) {
      setError("请输入不超过 512 字节的 GitHub PR 链接。");
      return;
    }
    call("submitSolution", [pr], "提交方案");
  }

  function assetAction(action: "deposit" | "withdraw") {
    if (!cfg) return;
    try {
      const value = parseEther(assetAmount);
      if (value <= 0n) throw new Error("金额必须大于零。");
      void transaction(
        action === "deposit" ? "包装 ETH" : "提取 ETH",
        async (signer) => {
          const c = new Contract(cfg.weth, wethArtifact, signer);
          return action === "deposit"
            ? c.deposit({ value })
            : c.withdraw(value);
        },
      );
    } catch (e) {
      setError(errorText(e));
    }
  }

  const same = (a: string, b: string) => a?.toLowerCase() === b?.toLowerCase();
  const isReviewer = detail && same(account, detail.reviewer),
    isCreator = detail && same(account, detail.creator);
  const open = detail?.status === 1 && clock < detail.submitDeadline,
    reviewing =
      detail?.status === 1 &&
      clock >= detail.submitDeadline &&
      clock < detail.reviewDeadline;

  // 提交历史只保留"被覆盖的旧记录"：与当前方案相同的条目已在上方列表展示
  const shownHistory = history.filter((h: any) => {
    const current = submissions.find(
      (s: any) =>
        String(s.developer).toLowerCase() ===
        String(h.args.developer).toLowerCase(),
    );
    return !current || current.prUrl !== h.args.prUrl;
  });

  const go = (id: string) => {
    selectedRef.current = id;
    setSelected(id);
    setDetail(null);
    setSubmissions([]);
    setHistory([]);
    setContributions([]);
    setError("");
    setView("detail");
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(`已复制 ${short(text)}`);
    } catch {
      setNotice("复制失败，请手动选择复制");
    }
  };

  const poolRows = rows.filter((r) => r.poolTotal && BigInt(r.poolTotal) > 0n);
  const poolTokens = [...new Set(poolRows.map((r) => r.token))];
  const poolSum = poolRows.reduce((acc, r) => acc + BigInt(r.poolTotal), 0n);
  const poolLabel =
    poolTokens.length === 1
      ? `${formatEther(poolSum)} ${same(poolTokens[0], cfg?.token || "") ? "OBT" : "OBWETH"}`
      : poolTokens.length > 1
        ? "多资产"
        : "—";
  const syncLabel = sync?.ok
    ? sync.lag
      ? `同步中 · 落后 ${sync.lag}`
      : `已同步 · 区块 ${sync.cursor}`
    : "索引暂不可用";

  return (
    <div className="app">
      <header className="topbar">
        <button className="brand" onClick={() => setView("list")}>
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 32 32" width="26" height="26">
              <path
                d="M16 3 4 10v12l12 7 12-7V10L16 3Z"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
              />
              <path d="M16 9.5 9.5 13v6L16 22.5 22.5 19v-6L16 9.5Z" fill="currentColor" opacity=".55" />
            </svg>
          </span>
          <span className="brand-text">
            联合悬赏<small>开源问题协作平台</small>
          </span>
        </button>

        <nav className="nav" aria-label="主导航">
          <button
            className={view === "list" ? "active" : ""}
            onClick={() => setView("list")}
          >
            悬赏广场
          </button>
          <button
            className={view === "asset" ? "active" : ""}
            onClick={() => setView("asset")}
          >
            测试资产
          </button>
        </nav>

        <div className="topbar-right">
          <span className={`net ${wrong ? "bad" : ""}`} title="后端读取链上事件更新列表；区块号不代表交易确认数">
            <i className="dot" />
            {cfg ? `链 ${cfg.chainId}` : "读取配置"}
            <em>{syncLabel}</em>
          </span>
          {wrong && (
            <button className="ghost small" onClick={switchChain}>
              切网络
            </button>
          )}
          <button
            className="icon-btn"
            onClick={() => setTheme(theme === "light" ? "dark" : "light")}
            aria-label={theme === "light" ? "切换到深色" : "切换到浅色"}
            title={theme === "light" ? "切换到深色" : "切换到浅色"}
          >
            {theme === "light" ? (
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7">
                <path d="M20 14.4A8.4 8.4 0 1 1 9.6 4a6.6 6.6 0 0 0 10.4 10.4Z" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.2 5.2l1.4 1.4M17.4 17.4l1.4 1.4M18.8 5.2l-1.4 1.4M6.6 17.4l-1.4 1.4" />
              </svg>
            )}
          </button>
          <button
            className="wallet"
            onClick={selectAccount}
            disabled={accountRequestPending}
            aria-label={
              accountRequestPending
                ? "等待钱包确认账户请求"
                : account
                  ? `当前钱包账户 ${account}，选择账户`
                  : "连接钱包"
            }
          >
            {accountRequestPending ? (
              "等待钱包…"
            ) : account ? (
              <>
                <i className="dot live" />
                <span className="mono">{short(account)}</span>
                <span className="wallet-action">切换</span>
              </>
            ) : (
              "连接钱包"
            )}
          </button>
        </div>
      </header>

      <main className="shell">
        {error && (
          <div className="banner error" role="alert">
            <span>{error}</span>
            <button onClick={() => setError("")} aria-label="关闭错误">
              ×
            </button>
          </div>
        )}

        {view === "list" && (
          <>
            <section className="hero">
              <div className="hero-grid" aria-hidden="true" />
              <p className="eyebrow">开源协作 / ISSUE BOUNTY</p>
              <h1>
                把问题摆上货架
                <br />
                <span>让解决的每一步都上链。</span>
              </h1>
              <p className="lede">
                为公开 Issue 汇集资金、公开征集方案、按链上记录结算。
                出资、提交、审核，全部可验证、可追溯。
              </p>
              <div className="hero-actions">
                <button className="primary" onClick={() => setView("create")}>
                  发起悬赏 <span aria-hidden="true">↗</span>
                </button>
                <button className="ghost" onClick={() => setView("asset")}>
                  查看测试资产
                </button>
              </div>

              <div className="metrics">
                <div className="metric">
                  <small>当前筛选</small>
                  <b>{total}</b>
                  <span>项悬赏</span>
                </div>
                <div className="metric">
                  <small>本页在托资金</small>
                  <b>{poolLabel}</b>
                  <span>合约托管中</span>
                </div>
                <div className="metric">
                  <small>链上时间</small>
                  <b className="mono">{clock ? shortDate(clock) : "读取中"}</b>
                  <span>{wrong ? "钱包网络不一致" : `链 ${cfg?.chainId ?? "—"} · 只读 RPC`}</span>
                </div>
              </div>
            </section>

            <section className="board">
              <div className="board-head">
                <div>
                  <h2>
                    {scope === "active"
                      ? "正在协作"
                      : scope === "settled"
                        ? "已结算"
                        : "全部悬赏"}
                  </h2>
                  <p>点击卡片查看资金、方案与操作</p>
                </div>
                <div className="controls">
                  <div className="segmented" role="tablist">
                    {(
                      [
                        ["active", "进行中"],
                        ["settled", "已结算"],
                        ["all", "全部"],
                      ] as const
                    ).map(([key, text]) => (
                      <button
                        key={key}
                        role="tab"
                        aria-selected={scope === key}
                        className={scope === key ? "active" : ""}
                        onClick={() => {
                          setScope(key);
                          setPage(1);
                        }}
                      >
                        {text}
                      </button>
                    ))}
                  </div>
                  {account && (
                    <label className="switch">
                      <input
                        type="checkbox"
                        checked={onlyMine}
                        onChange={(e) => {
                          setOnlyMine(e.target.checked);
                          setPage(1);
                        }}
                      />
                      <span className="track" />
                      只看与我相关
                    </label>
                  )}
                </div>
              </div>

              {rows.length === 0 ? (
                <div className="empty">
                  <b>
                    {scope !== "all" || onlyMine ? "该筛选下暂无悬赏" : "还没有悬赏"}
                  </b>
                  <p>
                    {scope !== "all" || onlyMine
                      ? "切换页签或关闭筛选，看看其他悬赏。"
                      : "部署并启动索引后，可以从第一项公开问题开始。"}
                  </p>
                  <button className="ghost" onClick={() => setView("create")}>
                    创建第一项悬赏 →
                  </button>
                </div>
              ) : (
                <div className="cards">
                  {rows.map((b) => {
                    const st = phase(
                      b.status,
                      Number(b.submitDeadline),
                      Number(b.reviewDeadline),
                      clock,
                    );
                    const tone = statusTone[b.status] || "slate";
                    const left = remaining(Number(b.submitDeadline), clock);
                    return (
                      <button className="card" key={b.id} onClick={() => go(b.id)}>
                        <span className="card-top">
                          <span className="repo mono">{repoOf(b.issueUrl)}</span>
                          <span className={`pill ${tone}`}>{st}</span>
                        </span>
                        <span className="card-title">
                          {b.acceptanceCriteria || "发起人未填写验收说明"}
                        </span>
                        <span className="card-meta">
                          <span>
                            <small>奖池</small>
                            <b className="mono">
                              {formatEther(b.poolTotal)}{" "}
                              <em>{same(b.token, cfg?.token || "") ? "OBT" : "OBWETH"}</em>
                            </b>
                          </span>
                          <span>
                            <small>提交截止</small>
                            <b className="mono">{shortDate(b.submitDeadline)}</b>
                          </span>
                          <span>
                            <small>{left === "已截止" ? "状态" : "剩余"}</small>
                            <b className={left === "已截止" ? "muted" : "accent"}>{left}</b>
                          </span>
                        </span>
                        <span className="card-go" aria-hidden="true">↗</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {total > 20 && (
                <div className="pager">
                  <button
                    className="ghost"
                    disabled={page <= 1}
                    onClick={() => setPage(page - 1)}
                  >
                    上一页
                  </button>
                  <span className="mono">第 {page} 页</span>
                  <button
                    className="ghost"
                    disabled={page * 20 >= total}
                    onClick={() => setPage(page + 1)}
                  >
                    下一页
                  </button>
                </div>
              )}
            </section>
          </>
        )}

        {view === "create" && (
          <section className="page">
            <button className="back" onClick={() => setView("list")}>
              ← 返回悬赏广场
            </button>
            <div className="page-head">
              <h1>发起一项悬赏</h1>
              <p>先描述问题和验收要求，审核人接受后，其他人才能出资或提交方案。</p>
            </div>

            <form onSubmit={create} className="create-layout">
              <div className="panel form">
                <label className="field">
                  <span>GitHub Issue 链接</span>
                  <input
                    value={issue}
                    onChange={(e) => setIssue(e.target.value)}
                    placeholder="https://github.com/owner/repo/issues/1"
                    required
                  />
                  <small>{bytes(issue)} / 512 字节</small>
                </label>

                <label className="field">
                  <span>验收说明</span>
                  <textarea
                    value={criteria}
                    onChange={(e) => setCriteria(e.target.value)}
                    rows={4}
                    placeholder="说明需要解决的问题和验收方式"
                  />
                  <small>{bytes(criteria)} / 1024 字节 · 内容公开上链</small>
                </label>

                <label className="field">
                  <span>审核人钱包地址</span>
                  <input
                    value={reviewer}
                    onChange={(e) => setReviewer(e.target.value)}
                    placeholder="0x…"
                    required
                  />
                </label>

                <div className="row">
                  <label className="field">
                    <span>奖池资产</span>
                    <select value={token} onChange={(e) => setToken(e.target.value)}>
                      <option value="token">测试代币 OBT</option>
                      <option value="weth">包装测试 ETH · OBWETH</option>
                    </select>
                  </label>

                  <label className="field">
                    <span>首笔出资</span>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      required
                    />
                  </label>
                </div>

                <div className="row">
                  <label className="field">
                    <span>提交截止时间</span>
                    <input
                      type="datetime-local"
                      value={submit}
                      onChange={(e) => setSubmit(e.target.value)}
                      required
                    />
                  </label>

                  <label className="field">
                    <span>审核截止时间</span>
                    <input
                      type="datetime-local"
                      value={review}
                      onChange={(e) => setReview(e.target.value)}
                      required
                    />
                  </label>
                </div>

                <p className="hint">
                  时间按本地时区输入，实际判断以链上区块时间为准（当前链上时间：
                  {clock ? date(clock) : "读取中"}）。创建前可能需要一笔代币授权交易。
                </p>

                {wrong && (
                  <p className="hint alert" role="alert">
                    钱包网络与平台不符（平台链 ID {cfg?.chainId}），请先切换。
                    <button className="link" type="button" onClick={switchChain}>
                      切换钱包网络
                    </button>
                  </p>
                )}

                <button className="primary block" disabled={busy || !account || !!wrong}>
                  {busy ? "处理中…" : "授权并创建悬赏"}
                </button>
              </div>

              <aside className="panel preview">
                <div className="preview-head">
                  <small>实时预览</small>
                  <span className="pill mint">草稿</span>
                </div>
                <div className="card-top">
                  <span className="repo mono">
                    {issue ? repoOf(issue) : "owner/repo/issues/1"}
                  </span>
                </div>
                <p className="card-title">
                  {criteria || "验收说明会显示在这里，公开上链，请勿填写敏感信息。"}
                </p>
                <div className="card-meta">
                  <div>
                    <small>奖池</small>
                    <b className="mono">
                      {amount || "0.0"}{" "}
                      <em>{token === "token" ? "OBT" : "OBWETH"}</em>
                    </b>
                  </div>
                  <div>
                    <small>提交截止</small>
                    <b className="mono">
                      {submit
                        ? new Date(submit).toLocaleString("zh-CN", {
                            month: "2-digit",
                            day: "2-digit",
                            hour: "2-digit",
                            minute: "2-digit",
                          })
                        : "—"}
                    </b>
                  </div>
                  <div>
                    <small>审核人</small>
                    <b className="mono">
                      {normalizeAddress(reviewer) ? short(reviewer) : "未填写"}
                    </b>
                  </div>
                </div>
                <ul className="checklist">
                  <li className={validGithub(issue, "issues") ? "ok" : ""}>Issue 链接格式</li>
                  <li className={normalizeAddress(reviewer) ? "ok" : ""}>审核人地址</li>
                  <li className={amount && Number(amount) > 0 ? "ok" : ""}>首笔出资</li>
                  <li className={submit && review ? "ok" : ""}>两个截止时间</li>
                </ul>
              </aside>
            </form>
          </section>
        )}

        {view === "asset" && (
          <section className="page">
            <div className="page-head">
              <h1>测试资产</h1>
              <p>这些资产仅用于测试，不具有真实价值。</p>
            </div>

            <div className="balance-grid">
              <div className="panel balance">
                <small>测试 ETH</small>
                <b className="mono">{Number(balances.eth).toFixed(4)}</b>
                <span>原生币 · 用于手续费</span>
              </div>
              <div className="panel balance">
                <small>测试代币 OBT</small>
                <b className="mono">{Number(balances.token).toFixed(4)}</b>
                <span>ERC20 · 部署者分发</span>
              </div>
              <div className="panel balance">
                <small>包装测试 ETH · OBWETH</small>
                <b className="mono">{Number(balances.weth).toFixed(4)}</b>
                <span>1:1 可兑换回 ETH</span>
              </div>
            </div>

            <div className="panel wrap">
              <div>
                <h2>包装或提取 ETH</h2>
                <p className="hint">
                  以 1:1 转换测试 ETH 与本项目部署的 OBWETH。
                  {cfg?.chainId === 31337
                    ? "OBT 由本地部署者分发给前五个测试账户。"
                    : "OBT 由本项目测试代币部署者分发。"}
                  请勿向合约地址直接转账。
                </p>
              </div>
              <label className="field">
                <span>数量</span>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={assetAmount}
                  onChange={(e) => setAssetAmount(e.target.value)}
                  placeholder="0.0"
                />
              </label>
              <div className="actions">
                <button
                  className="primary"
                  disabled={busy || !account || !!wrong}
                  onClick={() => assetAction("deposit")}
                >
                  包装 ETH
                </button>
                <button
                  className="ghost"
                  disabled={busy || !account || !!wrong}
                  onClick={() => assetAction("withdraw")}
                >
                  提取 ETH
                </button>
              </div>
            </div>
          </section>
        )}

        {view === "detail" && (
          <section className="page">
            <button className="back" onClick={() => setView("list")}>
              ← 返回悬赏广场
            </button>

            {!detail ? (
              <div className="skeleton">
                <div className="sk-line w40" />
                <div className="sk-line w70" />
                <div className="sk-block" />
              </div>
            ) : (
              <>
                <div className="detail-head">
                  <div>
                    <p className="eyebrow">
                      悬赏 #{selected} ·{" "}
                      {phase(
                        stateNames[detail.status],
                        detail.submitDeadline,
                        detail.reviewDeadline,
                        clock,
                      )}
                    </p>
                    <h1>公开问题悬赏</h1>
                    <a
                      className="issue-link mono"
                      href={validGithub(detail.issueUrl, "issues") ? detail.issueUrl : undefined}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {repoOf(detail.issueUrl)} ↗
                    </a>
                  </div>
                  <div className="pool">
                    <small>累计奖池</small>
                    <b className="mono">{formatEther(detail.poolTotal)}</b>
                    <span>{same(detail.token, cfg?.token || "") ? "OBT" : "OBWETH"}</span>
                  </div>
                </div>

                <div className="timeline">
                  {[
                    { label: "发起", at: 0, done: true },
                    { label: "提交截止", at: detail.submitDeadline, done: clock >= detail.submitDeadline },
                    { label: "审核截止", at: detail.reviewDeadline, done: clock >= detail.reviewDeadline },
                    { label: "结算", at: 0, done: detail.status >= 2 },
                  ].map((s, i) => (
                    <div
                      key={s.label}
                      className={`step ${s.done ? "done" : ""} ${
                        !s.done && (i === 0 || clock < (detail.submitDeadline || 0)) ? "" : ""
                      }`}
                    >
                      <i />
                      <span>{s.label}</span>
                      {s.at > 0 && <em className="mono">{shortDate(s.at)}</em>}
                    </div>
                  ))}
                </div>

                <div className="detail-layout">
                  <div className="detail-main">
                    <section className="panel">
                      <h2>验收说明</h2>
                      <p className="criteria">{detail.acceptanceCriteria || "发起人未填写验收说明。"}</p>
                    </section>

                    <section className="panel">
                      <h2>
                        方案提交 <span className="count">{submissions.length}</span>
                      </h2>
                      {submissions.length ? (
                        submissions.map((s) => (
                          <div className="data-row" key={s.developer}>
                            <button className="addr mono" onClick={() => copy(s.developer)}>
                              {short(s.developer)}
                            </button>
                            <a
                              className="mono"
                              href={validGithub(s.prUrl, "pull") ? s.prUrl : undefined}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {s.prUrl.replace("https://github.com/", "")} ↗
                            </a>
                          </div>
                        ))
                      ) : (
                        <p className="muted">尚无索引到的方案。</p>
                      )}

                      {shownHistory.length > 0 && (
                        <details className="history">
                          <summary>查看提交历史（{shownHistory.length}）</summary>
                          {shownHistory.map((h: any) => (
                            <div className="data-row" key={`${h.transactionHash}:${h.logIndex}`}>
                              <span className="mono muted">
                                {short(h.args.developer)} · 区块 {h.blockNumber}
                              </span>
                              <a
                                className="mono"
                                href={validGithub(h.args.prUrl, "pull") ? h.args.prUrl : undefined}
                                target="_blank"
                                rel="noreferrer"
                              >
                                {h.args.prUrl.replace("https://github.com/", "")} ↗
                              </a>
                            </div>
                          ))}
                        </details>
                      )}

                      {open && (
                        <div className="inline-form">
                          <label className="field">
                            <span>你的 PR 链接</span>
                            <input
                              value={pr}
                              onChange={(e) => setPr(e.target.value)}
                              placeholder="https://github.com/owner/repo/pull/1"
                            />
                          </label>
                          <button
                            className="ghost"
                            disabled={busy || !account || !!wrong}
                            onClick={submitPr}
                          >
                            提交 / 更新方案
                          </button>
                        </div>
                      )}
                    </section>

                    <section className="panel">
                      <h2>出资记录</h2>
                      {contributions.length ? (
                        contributions.map((c) => (
                          <div className="data-row" key={c.address}>
                            <button className="addr mono" onClick={() => copy(c.address)}>
                              {short(c.address)}
                            </button>
                            <span className="mono">
                              {formatEther(c.amount)}{" "}
                              {same(detail.token, cfg?.token || "") ? "OBT" : "OBWETH"}
                              {c.refunded && c.refunded !== "0" ? (
                                <small className="muted"> 已退 {formatEther(c.refunded)}</small>
                              ) : Number(detail.status) >= 4 ? (
                                <small className="muted"> 未退</small>
                              ) : null}
                            </span>
                          </div>
                        ))
                      ) : (
                        <p className="muted">暂无索引数据。</p>
                      )}
                      <p className="hint">记录显示累计出资，退款情况以链上数据为准。</p>
                    </section>
                  </div>

                  <aside className="detail-side">
                    <div className="panel facts">
                      <div className="fact">
                        <small>发起人</small>
                        <button className="addr mono" onClick={() => copy(detail.creator)}>
                          {short(detail.creator)}
                        </button>
                      </div>
                      <div className="fact">
                        <small>审核人</small>
                        <button className="addr mono" onClick={() => copy(detail.reviewer)}>
                          {short(detail.reviewer)}
                        </button>
                      </div>
                      <div className="fact">
                        <small>提交截止</small>
                        <span className="mono">{shortDate(detail.submitDeadline)}</span>
                      </div>
                      <div className="fact">
                        <small>审核截止</small>
                        <span className="mono">{shortDate(detail.reviewDeadline)}</span>
                      </div>
                      <div className="fact">
                        <small>当前链上时间</small>
                        <span className="mono">{clock ? date(clock) : "读取中"}</span>
                      </div>
                      <div className="fact">
                        <small>
                          {detail.status === 2 || detail.status === 3
                            ? "你的累计出资（不可退款）"
                            : "你的账面出资"}
                        </small>
                        <span className="mono">{formatEther(detail.own)}</span>
                      </div>
                      <button className="ghost block" onClick={() => void refresh(selected)}>
                        从链上刷新
                      </button>
                    </div>

                    <div className="panel actions-panel">
                      {detail.status === 0 && isReviewer && clock < detail.submitDeadline && (
                        <button
                          className="primary block"
                          disabled={busy}
                          onClick={() => call("acceptReview", [], "接受审核")}
                        >
                          接受审核
                        </button>
                      )}

                      {detail.status === 0 && (isCreator || clock >= detail.submitDeadline) && (
                        <button
                          className="ghost block"
                          disabled={busy}
                          onClick={() => call("cancelPending", [], "取消悬赏")}
                        >
                          取消悬赏
                        </button>
                      )}

                      {open && (
                        <>
                          <label className="field">
                            <span>追加金额</span>
                            <input
                              type="number"
                              min="0"
                              step="any"
                              value={fundAmount}
                              onChange={(e) => setFundAmount(e.target.value)}
                            />
                          </label>
                          <button
                            className="primary block"
                            disabled={busy || !account}
                            onClick={fund}
                          >
                            授权并出资
                          </button>
                        </>
                      )}

                      {reviewing && isReviewer && (
                        <>
                          <label className="field">
                            <span>获奖钱包地址（PR 作者）</span>
                            <input
                              value={winner}
                              onChange={(e) => setWinner(e.target.value)}
                              placeholder="须有有效提交"
                            />
                          </label>
                          <label className="field">
                            <span>合并证据哈希（merge commit）</span>
                            <input
                              value={proof}
                              onChange={(e) => setProof(e.target.value)}
                              placeholder="0x…64 位十六进制"
                            />
                          </label>
                          <button
                            className="primary block"
                            disabled={busy}
                            onClick={() => {
                              const winnerAddress = normalizeAddress(winner);
                              if (!winnerAddress) {
                                setError("获奖钱包地址无效，请填写 0x 开头的 40 位十六进制地址。");
                                return;
                              }
                              if (same(winnerAddress, account)) {
                                setError("审核人不能选择自己。");
                                return;
                              }
                              if (!/^0x[0-9a-fA-F]{64}$/.test(proof)) {
                                setError("请填写 32 字节的合并证据哈希（0x 加 64 位十六进制）。");
                                return;
                              }
                              call("selectWinner", [winnerAddress, proof], "确认合并事实");
                            }}
                          >
                            确认 PR 已合并
                          </button>
                        </>
                      )}

                      {detail.status === 2 && same(account, detail.winner) && (
                        <>
                          {(detail.released ?? 0n) < (detail.firstTranche ?? 0n) ? (
                            <button
                              className="primary block"
                              disabled={busy}
                              onClick={() => call("claimReward", [], "领取首笔奖励")}
                            >
                              领取首笔奖励（{formatEther(detail.firstTranche ?? 0n)}）
                            </button>
                          ) : clock >= detail.confirmedAt + detail.observationPeriod ? (
                            <button
                              className="primary block"
                              disabled={busy}
                              onClick={() => call("claimReward", [], "领取尾款奖励")}
                            >
                              领取尾款奖励
                            </button>
                          ) : (
                            <p className="hint">
                              尾款将于{" "}
                              {date(detail.confirmedAt + detail.observationPeriod)} 解锁；
                              观察期内出资人可提出异议。
                            </p>
                          )}
                        </>
                      )}

                      {detail.status === 2 &&
                        !same(account, detail.winner) &&
                        detail.own > 0n && (
                          <>
                            {clock <
                            detail.confirmedAt + detail.observationPeriod ? (
                              <button
                                className="ghost block"
                                disabled={busy}
                                onClick={() => call("challenge", [], "提出异议")}
                              >
                                对结果提出异议（票权 {formatEther(detail.own)}）
                              </button>
                            ) : (
                              <p className="hint">观察期已结束，异议窗口关闭。</p>
                            )}
                            <p className="hint">
                              已投异议票 {formatEther(detail.challengeVotes ?? 0n)} / 阈值{" "}
                              {formatEther(detail.poolTotal / 2n)}
                            </p>
                          </>
                        )}

                      {detail.status === 6 && (
                        <>
                          {same(account, detail.winner) &&
                            (detail.released ?? 0n) < (detail.firstTranche ?? 0n) && (
                              <button
                                className="primary block"
                                disabled={busy}
                                onClick={() => call("claimReward", [], "领取首笔奖励")}
                              >
                                领取首笔奖励
                              </button>
                            )}
                          {detail.own > 0n && (
                            <button
                              className="ghost block"
                              disabled={busy}
                              onClick={() =>
                                call("claimChallengeRefund", [], "领取争议退款")
                              }
                            >
                              领取争议退款
                            </button>
                          )}
                        </>
                      )}

                      {detail.status === 1 && clock >= detail.reviewDeadline && (
                        <button
                          className="ghost block"
                          disabled={busy || !account}
                          onClick={() => call("startRefund", [], "开启退款")}
                        >
                          开启退款
                        </button>
                      )}

                      {detail.status === 4 && detail.own > 0n && (
                        <button
                          className="primary block"
                          disabled={busy}
                          onClick={() => call("claimRefund", [], "领取退款")}
                        >
                          领取退款
                        </button>
                      )}

                      {!(
                        (detail.status === 0 && (isReviewer || isCreator || clock >= detail.submitDeadline)) ||
                        open ||
                        (reviewing && isReviewer) ||
                        (detail.status === 2 && same(account, detail.winner)) ||
                        (detail.status === 2 && !same(account, detail.winner) && detail.own > 0n) ||
                        detail.status === 6 ||
                        (detail.status === 1 && clock >= detail.reviewDeadline) ||
                        (detail.status === 4 && detail.own > 0n)
                      ) && <p className="muted">当前状态下没有可执行的操作。</p>}

                      <p className="hint">
                        审核人应核对 PR 已合并并记录合并哈希，而非评价方案优劣；审核人可能偏袒或拖延，
                        平台不验证 GitHub 身份，成果归属和退款后的使用需自行判断。
                      </p>
                    </div>
                  </aside>
                </div>
              </>
            )}
          </section>
        )}

        <footer className="footer">
          <span>联合悬赏 · 原型</span>
          <span>仅供本地链与测试网使用</span>
        </footer>
      </main>

      {notice && (
        <div className="toast" role="status">
          <i className="dot live" />
          <span className="mono">{notice}</span>
          <button onClick={() => setNotice("")} aria-label="关闭提示">
            ×
          </button>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
