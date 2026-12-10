# 合约与 API 接口说明

## 合约

- `TestToken`：部署者地址是不可变的唯一铸造者，`mint(to, amount)`；标准 ERC20 精度为 18。
- `WrappedEther`：`deposit()`、直接接收原生币时按 1:1 铸造，`withdraw(amount)` 先销毁再转回原生币，失败回滚；供应量不超过储备余额。
- `BountyEscrow(testToken, wrappedEther, observationPeriod)`：两个地址非零、不同且已有代码，作为不可变白名单；`observationPeriod`（秒，非零）为确认获奖者后冻结尾款的观察期。部署者须传入本项目实际部署的测试资产；构造函数不能证明代币实现的可信性。

## 悬赏接口

- `createBounty(issueUrl, acceptanceCriteria, reviewer, token, submitDeadline, reviewDeadline, amount)` 返回从 1 开始的 ID；调用前需授权。截止时间为秒级 UTC Unix 时间戳，以区块时间判断。
- 审核人不能是发起人（创建时校验）；审核人不能选自己为获奖者，且 `selectWinner` 必须提供非零的合并证据哈希 `mergeProof`（如 merge commit 哈希），随悬赏记录并在 `WinnerSelected` 事件中留痕。
- `acceptReview(id)`、`cancelPending(id)`、`contribute(id, amount)`、`submitSolution(id, prUrl)`、`selectWinner(id, developer, mergeProof)`、`claimReward(id)`、`challenge(id)`、`claimChallengeRefund(id)`、`startRefund(id)`、`claimRefund(id)`。
- 两段放款与出资人异议：`selectWinner` 后立即释放首笔（奖池一半，向下取整），尾款在观察期结束后释放；观察期内出资人按出资权重调用 `challenge(id)` 提出异议（每人一次），异议票权超过奖池一半即成立（状态 `Challenged`，尾款冻结）；出资人随后调用 `claimChallengeRefund(id)` 按"剩余可退额 × 我的出资 / 剩余未领出资"取回冻结尾款，最后一位领取者精确清零（状态 `Refunded`）；获奖者首笔不受异议影响。
- `getBounty(id)` 返回角色、资产、期限、状态、累计奖池、剩余退款、赢家、合并证据哈希、确认时间、首笔金额、已释放金额、异议票数和创建文本；`getContribution(id, account)` 返回可退款账面出资，退款成功后归零；`getSubmission(id, account)` 返回存在标记与最新 PR URL。
- 状态顺序：`Pending=0`、`Open=1`、`Selected=2`、`Paid=3`、`Refunding=4`、`Refunded=5`、`Challenged=6`。时间流逝不会自动发送交易；取消统一进入退款状态，由取消事件区分；`Selected` 期间部分领取后状态保持不变，全部释放才转 `Paid`。
- Issue 和 PR URL 的 UTF-8 字节数为 1–512，验收说明最多 1024 字节（允许空文本）；合约不检查链接格式或真实性。前端须使用相同的字节限制。
- 创建、接受、取消、出资、提交、选定、领奖、异议投票（`ChallengeVoted`）、异议成立（`WinnerChallenged`）、争议退款领取（`ChallengeClaimed`）、开启退款和退款领取分别发送对应事件；`BountyCreated` 包含初始出资与完整创建文本，`SolutionSubmitted` 记录历史更新。未通过业务函数直接转入的代币不计入奖池，也没有管理员提取入口。

## API 与索引

`GET /api/bounties`（链、状态、分页）、`GET /api/bounties/:id`、`/contributions`、`/submissions`（均指定网络及合约）、`GET /api/health`。事件以链 ID、合约地址、交易哈希和日志序号标识；持久化区块哈希和游标，重组时回滚并重建派生记录。金额用十进制字符串保存；API 不保管私钥或代签，链上状态为资金事实来源。已实现按部署配置区分的本地索引、游标、区块哈希和重组回滚。列表支持 `page`、`limit`（最大 100）、`status`（单个状态或逗号分隔的多个状态）、`account`（可选 40 位十六进制地址，仅返回该账户为发起人/审核人/获奖者/出资人/方案提交者之一的悬赏）、`chainId` 和 `contract`；详情及子资源可校验 `chainId` 和 `contract`。`/contributions` 返回累计出资与已退金额，`/submissions` 返回当前方案及提交历史；`/health` 返回游标、链头、延迟和错误。RPC 或索引失败时返回 503；确认数通过 `INDEX_CONFIRMATIONS` 配置，本地默认为 0。API 状态为索引快照，交易操作须以链上为准。
