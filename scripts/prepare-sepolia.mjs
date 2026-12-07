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

// 浏览器访问的 RPC/API 地址：本地默认指向本机后端；云端部署用同域相对路径
// （如 SITE_RPC_URL=/api/rpc SITE_API_BASE_URL=""），避免写死服务器地址。
// 用 ?? 而非 ||：允许显式传空字符串表示"同域"。
const rpcUrl = process.env.SITE_RPC_URL ?? "http://127.0.0.1:3002/api/rpc";
const apiBaseUrl = process.env.SITE_API_BASE_URL ?? "http://127.0.0.1:3002";

await mkdir(".tools/sepolia-site", { recursive: true });
await cp("frontend/dist", ".tools/sepolia-site", {
  recursive: true,
  force: true,
});
await writeFile(
  ".tools/sepolia-site/deployment.json",
  JSON.stringify({ ...cfg, rpcUrl, apiBaseUrl }, null, 2) + "\n",
);

console.log(
  `Sepolia 静态站点已准备在 .tools/sepolia-site；RPC=${rpcUrl} API=${apiBaseUrl || "同域"}`,
);
