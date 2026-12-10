import { network } from "hardhat";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";

// 默认仅允许 Sepolia；本地测试须显式指定 31337。
const expected = Number(process.env.DEPLOY_EXPECT_CHAIN_ID || "11155111");
if (![11155111, 31337].includes(expected))
  throw new Error("只允许 Sepolia 或 Hardhat 本地链");
const label = expected === 11155111 ? "sepolia" : "local-test";
const publicRpc = process.env.PUBLIC_RPC_URL;
if (!publicRpc)
  throw new Error("请设置供浏览器公开使用、无凭证的 PUBLIC_RPC_URL");
const url = new URL(publicRpc);
if (
  url.username ||
  url.password ||
  url.search ||
  (url.pathname !== "/" && url.pathname !== "") ||
  (expected === 11155111 && url.protocol !== "https:")
)
  throw new Error(
    "PUBLIC_RPC_URL 必须是无路径、无查询参数且不含凭证的公开 URL；Sepolia 须使用 HTTPS",
  );

const { ethers } = await network.create();
const provider = ethers.provider;
const chain = await provider.getNetwork();
if (chain.chainId !== BigInt(expected))
  throw new Error(`链 ID 不匹配：期望 ${expected}，实际 ${chain.chainId}`);
const [signer] = await ethers.getSigners();
if (!signer) throw new Error("没有配置部署账户");
const account = await signer.getAddress();
const balance = await provider.getBalance(account);
const fee = await provider.getFeeData();
const gasPrice = fee.maxFeePerGas ?? fee.gasPrice;
if (!gasPrice) throw new Error("RPC 未返回 Gas 价格");

const tokenFactory = await ethers.getContractFactory("TestToken", signer);
const wethFactory = await ethers.getContractFactory("WrappedEther", signer);
const escrowFactory = await ethers.getContractFactory("BountyEscrow", signer);
const tokenGas = await provider.estimateGas({
  ...(await tokenFactory.getDeployTransaction()),
  from: account,
});
const wethGas = await provider.estimateGas({
  ...(await wethFactory.getDeployTransaction()),
  from: account,
});

// 托管合约依赖已部署的资产地址，部署前采用保守上限估算；实际按交易回执记录。
const reserve = (tokenGas + wethGas + 4_000_000n + 200_000n) * gasPrice;
console.log(
  `链 ${expected}；部署账户 ${account}；余额 ${ethers.formatEther(
    balance,
  )} 测试 ETH；预算上限约 ${ethers.formatEther(reserve)} 测试 ETH`,
);
if (balance < reserve)
  throw new Error("测试 ETH 余额不足以覆盖保守 Gas 预算，请先补充测试 ETH");

await mkdir("deployments", { recursive: true });
const file = `deployments/${label}.json`;
type Entry = {
  txHash: string;
  address?: string;
  block?: number;
  gasUsed?: string;
};
type RecordFile = {
  chainId: number;
  account: string;
  publicRpc: string;
  stages: Record<string, Entry>;
};

let record: RecordFile;
try {
  record = JSON.parse(await readFile(file, "utf8"));
  if (
    record.chainId !== expected ||
    record.account.toLowerCase() !== account.toLowerCase()
  )
    throw new Error("已有记录的链或账户不匹配，请保留记录并检查");
} catch (e: any) {
  if (e?.code !== "ENOENT") throw e;
  record = { chainId: expected, account, publicRpc, stages: {} };
}

if (record.publicRpc !== publicRpc)
  throw new Error("已有部署记录的公开 RPC 与当前配置不一致");
async function save() {
  const temp = file + ".tmp";
  await writeFile(temp, JSON.stringify(record, null, 2) + "\n", {
    mode: 0o600,
  });
  await rename(temp, file);
}

async function deployed(name: string, factory: any, args: any[] = []) {
  let item = record.stages[name];
  if (!item) {
    const c = await factory.deploy(...args);
    const tx = c.deploymentTransaction();
    if (!tx) throw new Error(`${name} 未取得交易`);
    item = { txHash: tx.hash };
    record.stages[name] = item;
    await save();
    console.log(`${name} 已提交 ${tx.hash}`);
  }
  const receipt = await provider.waitForTransaction(item.txHash, 1, 180_000);
  if (!receipt)
    throw new Error(`${name} 等待交易超时，记录已保留，请检查后重试`);
  if (receipt.status !== 1 || !receipt.contractAddress)
    throw new Error(`${name} 部署失败，记录已保留，请检查交易`);
  const address = ethers.getAddress(receipt.contractAddress);
  if (item.address && item.address !== address)
    throw new Error(`${name} 部署地址与记录不一致`);
  if ((await provider.getCode(address)) === "0x")
    throw new Error(`${name} 地址没有代码`);
  item.address = address;
  item.block = receipt.blockNumber;
  item.gasUsed = String(receipt.gasUsed);
  await save();
  console.log(`${name} 已确认：${address}，区块 ${receipt.blockNumber}`);
  return address;
}

const token = await deployed("token", tokenFactory);
const weth = await deployed("weth", wethFactory);
const escrow = await deployed("escrow", escrowFactory, [token, weth, 600]);
const instance = await ethers.getContractAt("BountyEscrow", escrow, signer);
if (
  (await instance.testToken()).toLowerCase() !== token.toLowerCase() ||
  (await instance.wrappedEther()).toLowerCase() !== weth.toLowerCase()
)
  throw new Error("托管合约的资产配置不匹配");

const config = {
  chainId: expected,
  rpcUrl: publicRpc,
  token,
  weth,
  escrow,
  deploymentBlock: record.stages.escrow.block,
  apiBaseUrl: "",
};

await writeFile(
  `deployments/${label}.frontend.json`,
  JSON.stringify(config, null, 2) + "\n",
);
console.log(
  `部署完成。配置保存在 deployments/${label}.frontend.json；不自动覆盖当前前端配置。`,
);
