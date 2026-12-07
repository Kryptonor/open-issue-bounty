# 云端部署手册（Sepolia 演示环境）

> 文档中的域名（`bounty.example.com`）与 IP（`203.0.113.10`）均为**示例占位符**，实际部署时替换为真实值；请勿把真实公网地址提交到公开仓库。

## 架构

```
浏览器 (https://你的域名)
   │
   ▼
Caddy（80/443，自动 HTTPS）
   ├── 静态文件  → 前端构建产物（含 deployment.json）
   └── /api 反向代理 → 127.0.0.1:3002 Node 后端
                          ├── 只读 RPC 代理（/api/rpc）
                          ├── 悬赏查询 API（/api/bounties）
                          └── 事件索引（SQLite，按链+合约隔离）
```

- 前端 `deployment.json` 使用**同域相对路径**（`rpcUrl=/api/rpc`、`apiBaseUrl=""`），避免写死服务器地址；由 `scripts/prepare-sepolia.mjs` 通过环境变量生成（见下文）。
- 后端读取 `deployments/sepolia.public.json`（部署记录），自行连接公开只读 RPC 索引事件；交易仍由用户钱包签名发送。
- 后端持久化 SQLite 索引库；`INDEX_CONFIRMATIONS` 默认 0（与链头一致），可调。

## 前置条件

1. DNS：为域名添加 A 记录指向服务器公网 IP（如 `bounty.example.com → 203.0.113.10`）
2. 云安全组放行端口：**22**（SSH）、**80**、**443**
3. 服务器系统：Ubuntu（建议 22.04/24.04），内存 ≥ 1G

## 一、服务器安装 Node.js 24

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs
node -v   # 应显示 v24.x
```

## 二、上传部署包并解压

在本地生成部署包（见文末"打包命令"），上传到服务器：

```bash
# 本地 Windows（PowerShell）：
scp cloud-package.tar.gz root@203.0.113.10:/tmp/

# 服务器：
sudo mkdir -p /opt/open-issue-bounty
cd /opt/open-issue-bounty
sudo tar xzf /tmp/cloud-package.tar.gz
```

解压后目录结构：

```
/opt/open-issue-bounty/
├── site/                 # 前端静态站点（含 deployment.json）
├── backend/              # 后端构建产物（dist/index.js、dist/indexer.js）
└── config/sepolia.public.json   # 部署记录（后端读取）
```

## 三、安装 Caddy（自动 HTTPS + 反向代理）

```bash
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update
sudo apt install -y caddy
```

编辑 `/etc/caddy/Caddyfile`（`sudo nano /etc/caddy/Caddyfile`）：

```
bounty.example.com {
    root * /opt/open-issue-bounty/site
    file_server
    handle /api/* {
        reverse_proxy 127.0.0.1:3002
    }
}
```

启动并验证配置：

```bash
sudo systemctl reload caddy
sudo systemctl status caddy
```

首次启动会自动为域名申请 Let's Encrypt 证书（需 DNS 已生效、80/443 已放行）。

## 四、配置后端为系统服务

创建 `/etc/systemd/system/open-bounty-api.service`：

```ini
[Unit]
Description=Open Issue Bounty API
After=network.target

[Service]
WorkingDirectory=/opt/open-issue-bounty/backend
Environment=DEPLOYMENT_FILE=/opt/open-issue-bounty/config/sepolia.public.json
Environment=SQLITE_PATH=/opt/open-issue-bounty/data/index.sqlite
Environment=PORT=3002
Environment=FRONTEND_ORIGIN=https://bounty.example.com
ExecStart=/usr/bin/node dist/index.js
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

启动：

```bash
sudo mkdir -p /opt/open-issue-bounty/data
sudo systemctl daemon-reload
sudo systemctl enable --now open-bounty-api
sudo systemctl status open-bounty-api
```

## 五、验证清单

| 检查 | 命令/操作 | 预期 |
|---|---|---|
| 后端健康 | `curl -s https://bounty.example.com/api/health` | `ok: true`、chainId 11155111、合约为当前部署地址 |
| 站点配置 | `curl -s https://bounty.example.com/deployment.json` | rpcUrl `/api/rpc`、apiBaseUrl 空、当前合约地址 |
| 页面 | 浏览器打开 `https://bounty.example.com` | 正常渲染、新 logo、favicon |
| 列表 | 页面"悬赏广场" | 显示索引到的悬赏 |
| 钱包 | 队员电脑连接钱包（Sepolia） | 网络识别 11155111、可读余额 |

## 六、常见问题

- **证书申请失败**：确认 DNS A 记录已生效（`nslookup bounty.example.com`）、安全组放行 80/443；看 `journalctl -u caddy`
- **API 502**：后端未启动或 3002 未监听，看 `journalctl -u open-bounty-api`
- **索引落后**：`/api/health` 的 lag 字段；重启后端从游标续跑，无需清库
- **更新发布**：本地重新打包 → 覆盖 `/opt/open-issue-bounty/site` 与 `backend` → `sudo systemctl restart open-bounty-api` 与 `sudo systemctl reload caddy`

## 打包命令（本地执行）

部署包需包含：前端站点（**同域配置**）、后端构建产物、**后端运行时依赖**、合约 ABI 工件、部署记录。

```bash
# 1. 构建前后端
npm run compile
npm run build:frontend
npm run build:backend

# 2. 准备同域配置的站点（Git Bash 需 MSYS_NO_PATHCONV=1 防止 /api/rpc 被转换为 Windows 路径）
MSYS_NO_PATHCONV=1 SITE_RPC_URL=/api/rpc SITE_API_BASE_URL= npm run prepare:sepolia-site

# 3. 组装目录
rm -rf dist-cloud && mkdir -p dist-cloud/site dist-cloud/backend dist-cloud/config
cp -r .tools/sepolia-site/* dist-cloud/site/
cp -r backend/dist dist-cloud/backend/
mkdir -p dist-cloud/backend/artifacts/contracts/BountyEscrow.sol
cp artifacts/contracts/BountyEscrow.sol/BountyEscrow.json dist-cloud/backend/artifacts/contracts/BountyEscrow.sol/

# 4. 生成后端最小运行时依赖（express + ethers，约 26MB；不含 hardhat/react 等开发依赖）
mkdir -p dist-cloud-runtime && cd dist-cloud-runtime
printf '{\n  "name": "open-bounty-api",\n  "private": true,\n  "type": "module",\n  "dependencies": {\n    "express": "5.3.0",\n    "ethers": "6.17.0"\n  }\n}\n' > package.json
npm install --omit=dev --no-audit --no-fund
cd ..
cp -r dist-cloud-runtime/* dist-cloud/backend/

# 5. 部署记录与打包
cp deployments/sepolia.public.json dist-cloud/config/
cd dist-cloud && tar czf ../cloud-package.tar.gz site backend config
```

> 部署记录含公开地址，不含私钥；请勿把含凭证的配置打进包内。
> 后端启动后先做初始索引（从部署区块同步到链头），完成前端口不监听；`/api/health` 的 lag 归零即就绪。
