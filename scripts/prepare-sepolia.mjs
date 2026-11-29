import { cp, mkdir, readFile, writeFile } from "node:fs/promises";

let cfg;
try {
  cfg = JSON.parse(await readFile("deployments/sepolia.public.json", "utf8"));
} catch (error) {
  if (error?.code === "ENOENT")
    throw new Error(
      "缺少 Sepolia 部署配置，请先部署并核验，或按 README 配置 deployments/sepolia.public.json",
    );
  throw error;
}

if (cfg.chainId !== 11155111) throw new Error("不是 Sepolia 部署配置");

await mkdir(".tools/sepolia-site", { recursive: true });
await cp("frontend/dist", ".tools/sepolia-site", {
  recursive: true,
  force: true,
});
await writeFile(
  ".tools/sepolia-site/deployment.json",
  JSON.stringify(
    {
      ...cfg,
      rpcUrl: "http://127.0.0.1:3002/api/rpc",
      apiBaseUrl: "http://127.0.0.1:3002",
    },
    null,
    2,
  ) + "\n",
);

console.log(
  "Sepolia 静态站点已准备在 .tools/sepolia-site；只读 RPC 和 API 指向本机 3002。",
);
