import { Contract, JsonRpcProvider, getAddress, parseEther } from "ethers";
import { readFile } from "node:fs/promises";

const recipient = getAddress(process.argv[2] || "");
const cfg = JSON.parse(await readFile("deployment.local.json", "utf8"));
const provider = new JsonRpcProvider(cfg.rpcUrl, undefined, {
  cacheTimeout: -1,
});

try {
  if ((await provider.getNetwork()).chainId !== 31337n || cfg.chainId !== 31337)
    throw new Error("仅允许本地 Hardhat 链");

  const signer = await provider.getSigner(0);
  const abi = JSON.parse(
    await readFile("artifacts/contracts/TestToken.sol/TestToken.json", "utf8"),
  ).abi;
  const token = new Contract(cfg.token, abi, signer);
  if (
    (await token.minter()).toLowerCase() !==
    (await signer.getAddress()).toLowerCase()
  )
    throw new Error("本地账户不是代币铸造者");

  const eth = await signer.sendTransaction({
    to: recipient,
    value: parseEther("10"),
  });
  await eth.wait();
  const mint = await token.mint(recipient, parseEther("100"));
  await mint.wait();
  console.log(`已向本地测试地址 ${recipient} 发送 10 本地 ETH 和 100 OBT。`);
} finally {
  provider.destroy();
}
