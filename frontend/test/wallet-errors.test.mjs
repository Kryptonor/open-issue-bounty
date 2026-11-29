import { test } from "node:test";
import assert from "node:assert/strict";
import { errorText, observeWallet, selectWalletAccounts, walletChainId } from "../src/wallet-errors.mjs";

test("wallet and RPC errors produce actionable messages", () => {
  assert.match(errorText({ code: 4001 }), /拒绝/);
  assert.match(errorText({ code: -32002 }), /已有待处理/);
  assert.match(errorText({ message: "Request of type 'wallet_requestPermissions' already pending" }), /已有待处理/);
  assert.match(errorText({ info: { error: { code: 4902 } } }), /添加目标网络/);
  assert.match(errorText({ code: 4900 }), /断开/);
  assert.match(errorText({ code: 4200 }), /网站连接设置/);
  assert.match(errorText({ message: "could not coalesce error" }), /RPC/);
  assert.match(errorText({ message: "insufficient funds" }), /余额不足/);
  assert.match(errorText({ message: "InvalidTime" }), /链上时间/);
});

test("account selection requests wallet permission before reading accounts", async () => {
  const calls = [];
  const wallet = { request: async (request) => {
    calls.push(request);
    return request.method === "eth_accounts" ? ["selected-account"] : [];
  } };
  assert.deepEqual(await selectWalletAccounts(wallet), ["selected-account"]);
  assert.deepEqual(calls, [
    { method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] },
    { method: "eth_accounts" },
  ]);
  await assert.rejects(selectWalletAccounts({ request: async () => { throw { code: 4001 }; } }));
});

test("wallet events supersede stale initial responses and unsubscribe cleanly", async () => {
  const listeners = new Map();
  const pending = new Map();
  const wallet = {
    on: (name, callback) => listeners.set(name, callback),
    removeListener: (name, callback) => { if (listeners.get(name) === callback) listeners.delete(name); },
    request: ({ method }) => new Promise((resolve) => pending.set(method, resolve)),
  };
  const events = [];
  const cleanup = observeWallet(wallet, {
    accounts: (value) => events.push(["accounts", value]),
    chain: (value) => events.push(["chain", value]),
    disconnect: () => events.push(["disconnect"]),
    error: () => assert.fail("unexpected error"),
  });
  listeners.get("accountsChanged")(["new-account"]);
  listeners.get("chainChanged")("0xaa36a7");
  pending.get("eth_accounts")(["old-account"]);
  pending.get("eth_chainId")("0x7a69");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, [["accounts", ["new-account"]], ["chain", "0xaa36a7"]]);
  listeners.get("disconnect")();
  assert.deepEqual(events.slice(-3), [["accounts", []], ["chain", null], ["disconnect"]]);
  cleanup();
  assert.equal(listeners.size, 0);
});

test("wallet chain identifiers are validated", () => {
  assert.equal(walletChainId("0x7a69"), 31337);
  assert.equal(walletChainId("0xaa36a7"), 11155111);
  for (const value of [null, "31337", "0x", "0xxyz", "0x20000000000000"])
    assert.equal(walletChainId(value), null);
});
