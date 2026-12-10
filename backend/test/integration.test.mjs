import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContractFactory, JsonRpcProvider } from "ethers";
import { Indexer } from "../dist/indexer.js";

const PROOF = "0x" + "11".repeat(32);

test("本地多账户闭环、索引重启、重复同步与链重组", async () => {
  const rpc = JSON.parse(readFileSync("deployment.local.json", "utf8")).rpcUrl;
  const p = new JsonRpcProvider(rpc, undefined, { cacheTimeout: -1 });
  const [owner, reviewer, funder, developer] = await Promise.all(
    [0, 1, 2, 3].map((i) => p.getSigner(i)),
  );

  async function deploy(name, args = []) {
    const a = JSON.parse(
      readFileSync(`artifacts/contracts/${name}.sol/${name}.json`, "utf8"),
    );
    const c = await new ContractFactory(a.abi, a.bytecode, owner).deploy(
      ...args,
    );
    await c.waitForDeployment();
    return c;
  }

  const token = await deploy("TestToken"),
    weth = await deploy("WrappedEther"),
    escrow = await deploy("BountyEscrow", [
      await token.getAddress(),
      await weth.getAddress(),
      600n,
    ]);
  const receipt = await escrow.deploymentTransaction().wait();

  const config = {
    chainId: 31337,
    rpcUrl: rpc,
    token: await token.getAddress(),
    weth: await weth.getAddress(),
    escrow: await escrow.getAddress(),
    deploymentBlock: receipt.blockNumber,
  };

  const dir = mkdtempSync(join(tmpdir(), "bounty-index-"));
  const path = join(dir, "index.sqlite");
  let idx = new Indexer(config, path);

  try {
    await token.mint(await owner.getAddress(), 1000n);
    await token.mint(await funder.getAddress(), 1000n);
    await token.approve(config.escrow, 1000n);
    await token.connect(funder).approve(config.escrow, 1000n);

    const now = (await p.getBlock("latest")).timestamp;
    const submit = now + 100,
      review = now + 200;
    await escrow.createBounty(
      "https://github.com/a/b/issues/1",
      "test",
      await reviewer.getAddress(),
      config.token,
      submit,
      review,
      100n,
    );
    await escrow.connect(reviewer).acceptReview(1);
    await escrow.connect(funder).contribute(1, 20n);
    await escrow.connect(funder).contribute(1, 30n);
    await escrow
      .connect(developer)
      .submitSolution(1, "https://github.com/a/b/pull/1");
    await escrow
      .connect(developer)
      .submitSolution(1, "https://github.com/a/b/pull/2");

    await idx.sync();
    assert.equal(idx.health().ok, true);
    assert.equal(idx.snapshot()[0].poolTotal, "150");
    assert.equal(
      idx.snapshot()[0].contributions[(await funder.getAddress()).toLowerCase()]
        .amount,
      "50",
    );
    assert.equal(
      idx.snapshot()[0].submissions[
        (await developer.getAddress()).toLowerCase()
      ].prUrl,
      "https://github.com/a/b/pull/2",
    );
    const count = idx.events().length;
    await idx.sync();
    assert.equal(idx.events().length, count);
    assert.equal(idx.health().lag, 0);

    idx.close();
    idx = new Indexer(config, path);
    await idx.sync();
    assert.equal(idx.events().length, count);

    const snapshot = await p.send("evm_snapshot", []);
    await p.send("evm_setNextBlockTimestamp", [submit]);
    await escrow
      .connect(reviewer)
      .selectWinner(1, await developer.getAddress(), PROOF);
    await escrow.connect(developer).claimReward(1);
    await idx.sync();
    assert.equal(idx.snapshot()[0].status, "Selected");
    assert.equal(idx.snapshot()[0].released, "75");
    assert.equal(await token.balanceOf(await developer.getAddress()), 75n);
    await p.send("evm_setNextBlockTimestamp", [submit + 600]);
    await escrow.connect(developer).claimReward(1);
    await idx.sync();
    assert.equal(idx.snapshot()[0].status, "Paid");
    assert.equal(idx.snapshot()[0].released, "150");
    assert.equal(await token.balanceOf(await developer.getAddress()), 150n);
    const winnerEvents = idx.events().filter((e) => e.name === "WinnerSelected");
    assert.equal(winnerEvents.length, 1);
    assert.equal(winnerEvents[0].args.mergeProof, PROOF);

    assert.equal(await p.send("evm_revert", [snapshot]), true);
    await p.send("evm_setNextBlockTimestamp", [review]);
    await escrow.startRefund(1);
    await escrow.connect(funder).claimRefund(1);
    await idx.sync();
    assert.equal(idx.health().ok, true);
    assert.equal(idx.snapshot()[0].status, "Refunding");
    assert.equal(
      idx.snapshot()[0].contributions[(await funder.getAddress()).toLowerCase()]
        .refunded,
      "50",
    );
    assert.equal(
      idx.events().some((e) => e.name === "WinnerSelected"),
      false,
    );

    await escrow.claimRefund(1);
    await idx.sync();
    assert.equal(idx.snapshot()[0].status, "Refunded");
    const now2 = (await p.getBlock("latest")).timestamp;
    await weth.deposit({ value: 500n });
    await weth.approve(config.escrow, 500n);
    await escrow.createBounty(
      "https://github.com/a/b/issues/2",
      "weth",
      await reviewer.getAddress(),
      config.weth,
      now2 + 100,
      now2 + 200,
      100n,
    );
    await escrow.connect(reviewer).acceptReview(2);
    await p.send("evm_setNextBlockTimestamp", [now2 + 200]);
    await escrow.startRefund(2);
    await escrow.claimRefund(2);
    assert.equal(await weth.balanceOf(await owner.getAddress()), 500n);
    await weth.withdraw(500n);
    assert.equal(await weth.totalSupply(), 0n);

    await idx.sync();
    assert.equal(idx.snapshot().length, 2);
    assert.equal(idx.snapshot()[0].status, "Refunded");

    // 出资人异议：确认后观察期内按出资权重投票，过半冻结尾款并比例退款
    const now3 = (await p.getBlock("latest")).timestamp;
    await escrow.createBounty(
      "https://github.com/a/b/issues/3",
      "challenge",
      await reviewer.getAddress(),
      config.token,
      now3 + 100,
      now3 + 200,
      100n,
    );
    await escrow.connect(reviewer).acceptReview(3);
    await escrow.connect(funder).contribute(3, 40n);
    await escrow
      .connect(developer)
      .submitSolution(3, "https://github.com/a/b/pull/3");
    await p.send("evm_setNextBlockTimestamp", [now3 + 100]);
    await escrow
      .connect(reviewer)
      .selectWinner(3, await developer.getAddress(), PROOF);
    await escrow.connect(developer).claimReward(3);
    await escrow.connect(funder).challenge(3);
    await escrow.challenge(3);
    await idx.sync();
    assert.equal(idx.snapshot()[0].status, "Challenged");
    assert.equal(idx.snapshot()[0].refundableRemaining, "70");
    await escrow.connect(funder).claimChallengeRefund(3);
    await escrow.claimChallengeRefund(3);
    await idx.sync();
    assert.equal(idx.snapshot()[0].status, "Refunded");
    assert.equal(idx.snapshot()[0].refundableRemaining, "0");
    assert.equal(idx.snapshot().length, 3);

    const other = await deploy("BountyEscrow", [config.token, config.weth, 600n]);
    const conf2 = {
      ...config,
      escrow: await other.getAddress(),
      deploymentBlock: (await other.deploymentTransaction().wait()).blockNumber,
    };
    await token.approve(conf2.escrow, 100n);
    const now4 = (await p.getBlock("latest")).timestamp;
    await other.createBounty(
      "https://github.com/other/repo/issues/1",
      "other",
      await reviewer.getAddress(),
      config.token,
      now4 + 100,
      now4 + 200,
      10n,
    );

    const second = new Indexer(conf2, path);
    await second.sync();
    assert.equal(second.snapshot()[0].id, "1");
    assert.equal(second.snapshot()[0].poolTotal, "10");
    assert.equal(idx.snapshot().find((b) => b.id === "1").poolTotal, "150");
    second.close();
    const differentChain = new Indexer({ ...conf2, chainId: 1 }, path);
    assert.equal(differentChain.snapshot().length, 0);
    await differentChain.sync();
    assert.equal(differentChain.health().ok, false);
    differentChain.close();
  } finally {
    idx.close();
    p.destroy();
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        rmSync(path + suffix);
      } catch {}
    }
    try {
      rmSync(dir);
    } catch {}
  }
});
