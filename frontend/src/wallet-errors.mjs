export function walletChainId(value) {
  if (typeof value !== "string" || !/^0x[0-9a-f]+$/i.test(value)) return null;
  const chain = Number(BigInt(value));
  return Number.isSafeInteger(chain) ? chain : null;
}

export async function selectWalletAccounts(wallet) {
  await wallet.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] });
  return wallet.request({ method: "eth_accounts" });
}

export function observeWallet(wallet, handlers) {
  let active = true;
  let accountVersion = 0;
  let chainVersion = 0;
  const accountsChanged = (accounts) => { accountVersion++; handlers.accounts(accounts); };
  const chainChanged = (chain) => { chainVersion++; handlers.chain(chain); };
  const disconnected = () => {
    accountsChanged([]);
    chainChanged(null);
    handlers.disconnect();
  };
  wallet.on("accountsChanged", accountsChanged);
  wallet.on("chainChanged", chainChanged);
  wallet.on("disconnect", disconnected);
  const initialAccountsVersion = accountVersion;
  const initialChainVersion = chainVersion;
  void wallet.request({ method: "eth_accounts" }).then((accounts) => {
    if (active && accountVersion === initialAccountsVersion) accountsChanged(accounts);
  }).catch((error) => { if (active) handlers.error(error); });
  void wallet.request({ method: "eth_chainId" }).then((chain) => {
    if (active && chainVersion === initialChainVersion) chainChanged(chain);
  }).catch((error) => { if (active) handlers.error(error); });
  return () => {
    active = false;
    wallet.removeListener("accountsChanged", accountsChanged);
    wallet.removeListener("chainChanged", chainChanged);
    wallet.removeListener("disconnect", disconnected);
  };
}

export function errorText(error) {
  const raw = error?.shortMessage || error?.reason || error?.message || String(error);
  const code = error?.code ?? error?.error?.code ?? error?.info?.error?.code;
  if (code === 4001 || code === "ACTION_REJECTED") return "你拒绝了钱包请求，可以重新操作。";
  if (code === -32002 || /request of type .* already pending/i.test(raw)) return "钱包中已有待处理的请求，请打开钱包完成或取消后再试。";
  if (code === 4900 || code === 4901) return "钱包与网络的连接已断开，请检查钱包网络后重试。";
  if (code === 4902) return "钱包尚未添加目标网络，请在钱包中添加后重试。";
  if (code === -32601 || code === 4200) return "钱包不支持页面选择账户，请在钱包的网站连接设置中授权目标账户。";
  if (/insufficient funds/i.test(raw)) return "余额不足，请检查测试资产或测试 ETH。";
  if (/InvalidTime/.test(raw)) return "当前链上时间已不在操作窗口，请刷新。";
  if (/Unauthorized/.test(raw)) return "当前钱包没有执行此操作的权限。";
  if (/InvalidState/.test(raw)) return "悬赏状态已变化，请刷新后重试。";
  if (/InvalidInput/.test(raw) || error?.data === "0xb4fa3fb3")
    return "输入或权限不符合合约规则（如审核人不能是发起人或本人）。";
  if (/could not coalesce error|network error|failed to fetch|network request failed/i.test(raw))
    return "钱包或 RPC 请求失败，请检查钱包连接、网络及 RPC 服务后重试。";
  return `操作失败：${raw}`;
}
