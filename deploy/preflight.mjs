import {
  ContractFactory,
  JsonRpcProvider,
  formatEther,
  getAddress,
} from "ethers";
import { readFile } from "node:fs/promises";

const address = getAddress(process.argv[2] || "");
const rpc =
  process.env.SEPOLIA_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com";
const provider = new JsonRpcProvider(rpc, undefined, { cacheTimeout: -1 });

try {
  const net = await provider.getNetwork();
  if (net.chainId !== 11155111n) throw new Error(`链 ID 错误: ${net.chainId}`);

  const balance = await provider.getBalance(address);
  const fees = await provider.getFeeData();
  const price = fees.maxFeePerGas ?? fees.gasPrice;
  if (!price) throw new Error("未返回 Gas 价格");

  let total = 0n;
  for (const name of ["TestToken", "WrappedEther"]) {
    const a = JSON.parse(
      await readFile(`artifacts/contracts/${name}.sol/${name}.json`, "utf8"),
    );
    const tx = await new ContractFactory(
      a.abi,
      a.bytecode,
    ).getDeployTransaction();
    const gas = await provider.estimateGas({ ...tx, from: address });
    total += gas;
    console.log(`${name} 部署估计: ${gas} Gas`);
  }

  const budget = (total + 4_000_000n + 200_000n) * price;
  console.log(
    `链 ID: ${net.chainId}; 部署者: ${address}; 余额: ${formatEther(
      balance,
    )} 测试 ETH; 保守预算上限: ${formatEther(budget)} 测试 ETH`,
  );
  if (balance < budget) throw new Error("测试 ETH 余额低于保守预算");
} finally {
  provider.destroy();
}
