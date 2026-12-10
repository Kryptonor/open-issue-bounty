# 开源问题联合悬赏平台

一个围绕公开 Issue 的协作悬赏原型：发起人创建悬赏并指定审核人，参与者共同出资，开发者提交或更新方案，审核人选择获奖者；审核超时未选出方案时，出资人可领取退款。

当前版本面向本地链与公开测试网，仅使用测试资产；尚未经过独立安全审计，不应使用真实资产。审核人可能偏袒或拖延，系统目前不自动验证 GitHub 身份或成果归属。链上数据公开，不应提交敏感信息。

开发者可以独立运行 Hardhat 本地链，完成合约部署、前后端联调与测试，无需 Sepolia 账户或测试网资产。Sepolia 是可选的另一套运行环境，需要单独部署并配置；两条链的数据和资产互不共享。

## 技术结构

- Solidity、OpenZeppelin 和 Hardhat：测试 ERC20、WETH、悬赏合约、测试与多网络配置。
- React、TypeScript、Vite 和 ethers.js：独立前端与浏览器钱包交互。
- Node.js、Express 和 SQLite：API、事件索引与同步进度；不保存钱包私钥。
- [合约与 API 接口](docs/interfaces.md)。

## 环境准备（Windows PowerShell）

在仓库根目录运行：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\setup-node.ps1
. .\scripts\use-node.ps1
npm ci
npm run compile
```

脚本安装 Node.js 24.13.1 到项目内 `.tools` 并校验下载；每个新终端须重新执行 `. .\scripts\use-node.ps1`。依赖安装及首次下载 Solidity 编译器需要网络。也可以自行准备兼容的 Node.js 和 npm；具体以实际构建结果为准。

## 启动本地环境

在仓库根目录的独立终端中依次运行以下命令；每个终端先执行 `. .\scripts\use-node.ps1`：

```powershell
# 终端 1：本地链
npm run node

# 终端 2：部署本地合约和分发测试代币
npm run compile
npm run deploy:local

# 终端 3：后端 API 与索引
npm run build:backend
npm run start:backend

# 终端 4：前端
npm run dev:frontend
```

浏览器访问 `http://127.0.0.1:5173`；钱包网络配置为 RPC `http://127.0.0.1:8545`、链 ID `31337`、符号 `ETH`。本地节点重启通常会清空数据，须重新部署并重启索引。Hardhat 默认测试密钥是公开的，绝不能用于真实资产或公开网络。

## 测试与构建

```powershell
npm test
npm run test:backend  # 需要专用本地链和部署配置；测试会推进并回滚本地链时间
node --test frontend/test/*.test.mjs
npm run build:frontend
npm run build:backend
```

`frontend/dist` 是前端静态构建产物，后端独立运行。API 默认监听 `127.0.0.1:3001`，事件索引保存在本地 SQLite；钱包直接签署交易，服务端不代签。

后端测试会改变本地链状态并回滚快照，请使用专门的临时检出和独立的 Hardhat 节点，先编译、构建后端并运行本地部署，再执行测试。不要对正在使用的开发链运行这些测试；部署脚本会覆盖本地部署配置。GitHub Actions 在隔离环境中运行这些检查。

审核超时且悬赏尚处于进行中时，需要先由任意账户开启退款，再由每个出资人各自领取。如果悬赏已经处于退款中（例如已开启退款或待接受悬赏被取消），有权出资人可直接通过一笔领取交易收回自己的份额。

## 协作方式

从最新 `dev` 创建独立功能分支，在分支提交并通过 Pull Request 合回 `dev`；稳定版本再合入 `main`。提交前运行相关测试并检查变更，不要提交本地配置、数据库或凭证。Pull Request 应说明改动、验证结果和未覆盖的场景。

## Sepolia 测试网

`deployments/sepolia.example.json` 仅为配置字段示例，地址为空，不能直接使用。当前仓库不绑定已部署实例；请先使用钱包部署页面或 Hardhat 部署入口部署与当前源码一致的测试合约，并核验交易与构造参数。历史部署使用不同的代币名称，不能被视为与本源码字节码一致。

钱包部署：编译并构建后启动本地静态前端，打开 `/deploy.html`；钱包切换 Sepolia（链 ID 11155111），由账户持有人逐笔确认三笔测试合约部署。部署记录只含公开数据；中断时先检查钱包和浏览器记录，避免重复发送。

命令行部署：按本机环境安全配置 `SEPOLIA_RPC_URL` 和部署账户密钥，可使用 Hardhat 加密 keystore；同时设置只包含公开地址的 `PUBLIC_RPC_URL`，运行 `npm run deploy:sepolia`。切勿将私钥、密码、令牌或包含凭证的 RPC 地址写入仓库、聊天或前端配置。

钱包部署完成并取得公开 JSON 后，可运行 `npm run import:sepolia -- <部署记录JSON> <部署账户公开地址>`，核对链 ID、交易回执、发送者、合约部署字节码及构造参数。核验成功后生成被忽略的 `deployments/sepolia.public.json`。命令行部署会生成 `deployments/sepolia.frontend.json`；确认其是本次真实部署后复制为 `deployments/sepolia.public.json`。

生成配置后，分别运行：

```powershell
npm run build:frontend
npm run prepare:sepolia-site

# 独立终端：Sepolia 索引及只读 RPC
$env:DEPLOYMENT_FILE = "deployments/sepolia.public.json"
$env:SQLITE_PATH = ".tools/sepolia-index.sqlite"
$env:INDEX_CONFIRMATIONS = "3"
$env:PORT = "3002"
$env:FRONTEND_ORIGIN = "http://127.0.0.1:4174"
npm run build:backend
npm run start:backend

# 另一终端：静态站点
Set-Location .tools/sepolia-site
python -m http.server 4174 --bind 127.0.0.1
```

打开 `http://127.0.0.1:4174` 并将钱包切换至 Sepolia。端口是本机 Web 服务地址，不是链 ID；前端、后端、合约地址和钱包必须指向同一网络。同一套源码支持本地网络与测试网，链上状态和余额互不共享。

## 状态与边界

索引按链与合约隔离，并对重复事件和链重组进行恢复；索引是查询辅助，资金和操作权限以链上状态为准。钱包拒绝、RPC 异常或网络不匹配时应检查页面提示和交易回执。出资人分别领取退款，未领取资金保留；不可向托管合约直接转账。

项目以 MIT 许可证开源，详见 [LICENSE](LICENSE)。
