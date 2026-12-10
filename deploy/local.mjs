import { JsonRpcProvider, ContractFactory, parseEther } from "ethers";
import { readFile, writeFile, mkdir } from "node:fs/promises";

const rpcUrl = process.env.LOCAL_RPC_URL || "http://127.0.0.1:8545";
const provider = new JsonRpcProvider(rpcUrl);
const network = await provider.getNetwork();
if (network.chainId !== 31337n)
  throw new Error("仅允许在 Hardhat 本地链运行此脚本");

const signer = await provider.getSigner(0);
async function deploy(name, args = []) {
  const artifact = JSON.parse(
    await readFile(`artifacts/contracts/${name}.sol/${name}.json`, "utf8"),
  );
  const contract = await new ContractFactory(
    artifact.abi,
    artifact.bytecode,
    signer,
  ).deploy(...args);
  const receipt = await contract.deploymentTransaction().wait();
  return { contract, receipt };
}

const token = await deploy("TestToken");
const weth = await deploy("WrappedEther");
const escrow = await deploy("BountyEscrow", [
  await token.contract.getAddress(),
  await weth.contract.getAddress(),
  600,
]);

for (let i = 0; i < 5; i++)
  await (
    await token.contract.mint(
      await (await provider.getSigner(i)).getAddress(),
      parseEther("10000"),
    )
  ).wait();

const config = {
  chainId: Number(network.chainId),
  rpcUrl,
  token: await token.contract.getAddress(),
  weth: await weth.contract.getAddress(),
  escrow: await escrow.contract.getAddress(),
  deploymentBlock: escrow.receipt.blockNumber,
  apiBaseUrl: "",
};

await mkdir("frontend/public", { recursive: true });
const json = JSON.stringify(config, null, 2) + "\n";
await writeFile("deployment.local.json", json);
await writeFile("frontend/public/deployment.json", json);
console.log(json);
