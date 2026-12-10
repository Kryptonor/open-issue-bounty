import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import {
  BrowserProvider,
  Contract,
  ContractFactory,
  formatEther,
  parseEther,
} from "ethers";
import tokenArtifact from "../../artifacts/contracts/TestToken.sol/TestToken.json";
import wethArtifact from "../../artifacts/contracts/WrappedEther.sol/WrappedEther.json";
import escrowArtifact from "../../artifacts/contracts/BountyEscrow.sol/BountyEscrow.json";
import "./style.css";

declare global {
  interface Window {
    ethereum?: any;
  }
}

type Entry = { hash: string; address?: string; block?: number };
type RecordFile = {
  chainId: number;
  account: string;
  stages: Record<string, Entry>;
};

const key = "open-bounty-sepolia-deployment-v1";

function App() {
  const [mintAmount, setMintAmount] = useState("100"),
    [mintHash, setMintHash] = useState("");
  const [account, setAccount] = useState(""),
    [message, setMessage] = useState("请先连接仅用于测试的 Sepolia 账户。"),
    [busy, setBusy] = useState(false),
    [result, setResult] = useState("");
  async function start() {
    setBusy(true);
    try {
      if (!window.ethereum)
        throw new Error("未检测到钱包扩展，请在 Chrome 中打开并解锁钱包。");
      const provider = new BrowserProvider(window.ethereum);
      await provider.send("eth_requestAccounts", []);
      if ((await provider.getNetwork()).chainId !== 11155111n)
        throw new Error("请在钱包中切换到 Sepolia（链 ID 11155111）。");
      const signer = await provider.getSigner();
      const address = await signer.getAddress();
      setAccount(address);
      const balance = await provider.getBalance(address);
      if (balance === 0n) throw new Error("账户没有 Sepolia 测试 ETH。");

      let record: RecordFile = JSON.parse(
        localStorage.getItem(key) || "null",
      ) || {
        chainId: 11155111,
        account: address,
        stages: {},
      };
      if (
        record.account.toLowerCase() !== address.toLowerCase() ||
        record.chainId !== 11155111
      )
        throw new Error("已有部署记录属于其他账户，请先保留并核对已有记录。");

      const save = () => localStorage.setItem(key, JSON.stringify(record));
      async function deploy(name: string, artifact: any, args: any[] = []) {
        let step = record.stages[name];
        if (!step) {
          const net = await provider.getNetwork();
          const accounts = await provider.send("eth_accounts", []);
          if (
            net.chainId !== 11155111n ||
            String(accounts[0] || "").toLowerCase() !== address.toLowerCase()
          )
            throw new Error("钱包账户或网络已变化，请恢复后重试。");
          setMessage(`请在钱包确认 ${name} 部署；当前账户 ${address}。`);
          const factory = new ContractFactory(
            artifact.abi,
            artifact.bytecode,
            signer,
          );
          const contract = await factory.deploy(...args);
          const tx = contract.deploymentTransaction();
          if (!tx) throw new Error("无法读取交易哈希");
          step = { hash: tx.hash };
          record.stages[name] = step;
          save();
        }
        setMessage(`${name} 已提交 ${step.hash}，等待链上确认…`);
        const receipt = await provider.waitForTransaction(step.hash, 1, 180000);
        if (!receipt || receipt.status !== 1 || !receipt.contractAddress)
          throw new Error(
            `${name} 尚未确认或部署失败；记录已保留，请检查后重试。`,
          );
        if ((await provider.getCode(receipt.contractAddress)) === "0x")
          throw new Error(`${name} 地址没有合约代码`);
        if (
          step.address &&
          step.address.toLowerCase() !== receipt.contractAddress.toLowerCase()
        )
          throw new Error(`${name} 记录地址不匹配`);
        step.address = receipt.contractAddress;
        step.block = receipt.blockNumber;
        save();
        return step.address;
      }

      // 演示部署使用 10 分钟观察期；生产语义可按需调整（构造参数）。
      const observationPeriod = 600;
      const token = await deploy("测试 ERC20", tokenArtifact);
      const weth = await deploy("测试 WETH", wethArtifact);
      const escrow = await deploy("悬赏托管合约", escrowArtifact, [
        token,
        weth,
        observationPeriod,
      ]);

      const c = new Contract(escrow, escrowArtifact.abi, provider);
      if (
        (await c.testToken()).toLowerCase() !== token.toLowerCase() ||
        (await c.wrappedEther()).toLowerCase() !== weth.toLowerCase()
      )
        throw new Error("托管合约资产地址不匹配");
      const config = {
        chainId: 11155111,
        rpcUrl: "https://ethereum-sepolia-rpc.publicnode.com",
        token,
        weth,
        escrow,
        observationPeriod,
        deploymentBlock: record.stages["悬赏托管合约"].block,
        apiBaseUrl: "",
      };

      setResult(
        JSON.stringify({ config, transactions: record.stages }, null, 2),
      );
      setMessage(
        `部署已确认。部署前余额 ${formatEther(
          balance,
        )} 测试 ETH；复制下方公开部署记录后交回 Codex。`,
      );
    } catch (e: any) {
      setMessage(
        `未完成：${
          e?.shortMessage || e?.message || String(e)
        }。已提交的交易记录保存在当前浏览器中，切勿重复创建。`,
      );
    } finally {
      setBusy(false);
    }
  }

  async function mint() {
    setBusy(true);
    try {
      if (!window.ethereum) throw new Error("未检测到钱包");
      const provider = new BrowserProvider(window.ethereum);
      if ((await provider.getNetwork()).chainId !== 11155111n)
        throw new Error("请切换到 Sepolia");
      const signer = await provider.getSigner();
      const address = await signer.getAddress();
      const record: RecordFile = JSON.parse(
        localStorage.getItem(key) || "null",
      );
      if (
        !record ||
        record.account.toLowerCase() !== address.toLowerCase() ||
        !record.stages["测试 ERC20"]?.address
      )
        throw new Error("请先完成并确认同一钱包的部署");

      const token = new Contract(
        record.stages["测试 ERC20"].address!,
        tokenArtifact.abi,
        signer,
      );
      if ((await token.minter()).toLowerCase() !== address.toLowerCase())
        throw new Error("当前账户不是铸造者");

      const amount = parseEther(mintAmount);
      if (amount <= 0n) throw new Error("数量必须大于零");
      setMessage("请在钱包确认向自己的测试账户铸造 OBT。");
      const tx = await token.mint(address, amount);
      setMintHash(tx.hash);
      setMessage(`铸造交易 ${tx.hash} 等待确认…`);
      const receipt = await tx.wait();
      if (!receipt || receipt.status !== 1) throw new Error("铸造失败");
      setMessage(`已确认向 ${address} 铸造 ${mintAmount} OBT；交易 ${tx.hash}`);
    } catch (e: any) {
      setMessage(`铸造未完成：${e?.shortMessage || e?.message || String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="shell">
      <section className="content">
        <p className="breadcrumb">测试网络 / 合约部署</p>

        <div className="page-heading">
          <h1>Sepolia 合约部署</h1>
          <p>
            仅部署测试资产；每笔交易都由你在钱包中独立确认。部署使用 Hardhat
            编译的项目合约。
          </p>
        </div>

        <div className="message" role="status">
          {message}
        </div>

        <p className="hint">
          只使用专用测试账户。三笔合约部署会消耗 Sepolia 测试
          ETH；浏览器中保存交易哈希以便中断后继续。此页面使用独立的部署记录；继续前请先核对是否已有部署，避免重复交易。不要在任何页面或聊天中输入助记词或密码。
        </p>

        <div className="actions">
          <button
            className="primary"
            disabled={busy}
            onClick={() => void start()}
          >
            {busy ? "等待钱包或链上确认…" : "连接钱包并开始 / 继续部署"}
          </button>
          <a href="/">返回平台</a>
        </div>

        {account && <p className="hint">当前账户：{account}</p>}

        {result && (
          <>
            <label style={{ marginTop: 24 }}>
              向当前测试账户铸造 OBT
              <input
                type="number"
                step="any"
                min="0"
                value={mintAmount}
                onChange={(e) => setMintAmount(e.target.value)}
              />
            </label>
            <div className="actions">
              <button disabled={busy} onClick={() => void mint()}>
                在钱包中确认铸造
              </button>
            </div>
            {mintHash && <p className="hint">铸造交易：{mintHash}</p>}

            <label style={{ marginTop: 24 }}>
              公开部署记录（可复制，不包含密钥）
              <textarea readOnly rows={18} value={result} />
            </label>
          </>
        )}
      </section>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
