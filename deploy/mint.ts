import { network } from "hardhat";
import { readFile } from "node:fs/promises";

const { ethers } = await network.create();
const chain = await ethers.provider.getNetwork();
if (chain.chainId !== 11155111n) throw new Error("只允许 Sepolia 测试网");

const configFile =
  process.env.DEPLOYMENT_FILE || "deployments/sepolia.public.json";
const cfg = JSON.parse(await readFile(configFile, "utf8"));
if (cfg.chainId !== 11155111) throw new Error("部署配置链 ID 错误");

const [signer] = await ethers.getSigners();
const recipient = process.env.TEST_RECIPIENT;
const quantity = process.env.TEST_TOKEN_AMOUNT;
if (!recipient || !ethers.isAddress(recipient) || !quantity)
  throw new Error("须设置 TEST_RECIPIENT 测试账户和 TEST_TOKEN_AMOUNT 数量");

const amount = ethers.parseUnits(quantity, 18);
if (amount <= 0n) throw new Error("数量必须大于零");

const token = await ethers.getContractAt("TestToken", cfg.token, signer);
if (
  (await token.minter()).toLowerCase() !==
  (await signer.getAddress()).toLowerCase()
)
  throw new Error("当前账户不是测试代币铸造者");

const tx = await token.mint(recipient, amount);
console.log(`铸造交易: ${tx.hash}`);
const receipt = await tx.wait();
if (!receipt || receipt.status !== 1) throw new Error("铸造交易失败");
console.log(
  `已向 ${recipient} 分发 ${quantity} OBT；区块 ${receipt.blockNumber}`,
);
