import { readFile, writeFile, mkdir } from "node:fs/promises";
import { AbiCoder, JsonRpcProvider, getAddress } from "ethers";

const file = process.argv[2],
  expectedAccount = process.argv[3];
if (!file || !expectedAccount)
  throw new Error(
    "用法: node deploy/import-wallet.mjs <公开部署记录 JSON> <预期部署账户公开地址>",
  );

const account = getAddress(expectedAccount);
const input = JSON.parse(await readFile(file, "utf8"));
const config = input.config,
  stages = input.transactions;

if (
  !config ||
  !stages ||
  config.chainId !== 11155111 ||
  config.rpcUrl !== "https://ethereum-sepolia-rpc.publicnode.com"
)
  throw new Error("只接受指定 Sepolia 链和公开 RPC 配置");

const p = new JsonRpcProvider(config.rpcUrl, undefined, { cacheTimeout: -1 });
try {
  if ((await p.getNetwork()).chainId !== 11155111n)
    throw new Error("RPC 不是 Sepolia");

  const definitions = [
    ["测试 ERC20", "TestToken", "token"],
    ["测试 WETH", "WrappedEther", "weth"],
    ["悬赏托管合约", "BountyEscrow", "escrow"],
  ];
  for (const [stage, name, key] of definitions) {
    const item = stages[stage];
    if (!item?.hash || !config[key]) throw new Error(`${stage} 缺少交易或地址`);
    const address = getAddress(config[key]);
    const [tx, receipt, code] = await Promise.all([
      p.getTransaction(item.hash),
      p.getTransactionReceipt(item.hash),
      p.getCode(address),
    ]);
    if (
      !tx ||
      !receipt ||
      receipt.status !== 1 ||
      !receipt.contractAddress ||
      getAddress(receipt.contractAddress) !== address ||
      getAddress(tx.from) !== account ||
      code === "0x"
    )
      throw new Error(`${stage} 的链上交易、账户或部署地址验证失败`);
    const artifact = JSON.parse(
      await readFile(`artifacts/contracts/${name}.sol/${name}.json`, "utf8"),
    );
    let data = artifact.bytecode;
    if (key === "escrow")
      data += AbiCoder.defaultAbiCoder()
        .encode(
          ["address", "address", "uint64"],
          [config.token, config.weth, config.observationPeriod],
        )
        .slice(2);
    if (tx.data.toLowerCase() !== data.toLowerCase())
      throw new Error(`${stage} 的部署字节码或构造参数不匹配当前编译产物`);
    if (
      key === "escrow" &&
      receipt.blockNumber !== Number(config.deploymentBlock)
    )
      throw new Error("悬赏合约部署区块不匹配");
    console.log(
      `${name}: ${address}, block ${receipt.blockNumber}, tx ${item.hash}`,
    );
  }

  const safe = {
    chainId: 11155111,
    rpcUrl: config.rpcUrl,
    token: getAddress(config.token),
    weth: getAddress(config.weth),
    escrow: getAddress(config.escrow),
    deploymentBlock: Number(config.deploymentBlock),
    apiBaseUrl: "",
  };

  await mkdir("deployments", { recursive: true });
  await writeFile(
    "deployments/sepolia.frontend.json",
    JSON.stringify(safe, null, 2) + "\n",
  );
  await writeFile(
    "deployments/sepolia.public.json",
    JSON.stringify(safe, null, 2) + "\n",
  );
  await writeFile(
    "deployments/sepolia.wallet-verified.json",
    JSON.stringify({ account, config: safe, transactions: stages }, null, 2) +
      "\n",
  );

  console.log(
    "链上部署交易与构造参数已核对；尚未切换运行配置或验证区块浏览器源码。",
  );
} finally {
  p.destroy();
}
