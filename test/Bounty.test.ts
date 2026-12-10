import { expect } from "chai";
import { network } from "hardhat";
import { describe, it } from "mocha";

const PROOF = "0x" + "11".repeat(32);
const ZERO_PROOF = "0x" + "00".repeat(32);

async function setup(adversarial = false) {
  const { ethers, networkHelpers } = await network.create();
  const [owner, reviewer, funder, developer, other] = await ethers.getSigners();

  const token = await ethers.deployContract(
    adversarial ? "AdversarialToken" : "TestToken",
  );
  const weth = await ethers.deployContract("WrappedEther");
  const escrow = await ethers.deployContract("BountyEscrow", [
    await token.getAddress(),
    await weth.getAddress(),
    600n,
  ]);

  await token.mint(owner.address, 10000n);
  await token.mint(funder.address, 10000n);
  await token.approve(await escrow.getAddress(), 10000n);
  await token.connect(funder).approve(await escrow.getAddress(), 10000n);

  const now = await networkHelpers.time.latest();
  const submit = now + 1000,
    review = now + 2000;
  const create = async (
    asset = token,
    criteria = "验收说明",
    issue = "https://github.com/a/b/issues/1",
  ) =>
    escrow.createBounty(
      issue,
      criteria,
      reviewer.address,
      await asset.getAddress(),
      submit,
      review,
      100n,
    );

  return {
    ethers,
    networkHelpers,
    owner,
    reviewer,
    funder,
    developer,
    other,
    token,
    weth,
    escrow,
    submit,
    review,
    create,
  };
}

describe("Test assets", function () {
  it("restricts minting and supports ERC20 transfers and allowance", async function () {
    const { token, owner, funder, other } = await setup();
    expect(await token.name()).eq("Open Bounty Test Token");
    expect(await token.symbol()).eq("OBT");
    await expect(token.connect(other).mint(other.address, 1n)).to.be.rejected;
    await token.transfer(other.address, 50n);
    await token.connect(funder).approve(other.address, 30n);
    await token.connect(other).transferFrom(funder.address, other.address, 30n);
    expect(await token.balanceOf(other.address)).eq(80n);
    await expect(
      token.connect(other).transferFrom(funder.address, other.address, 1n),
    ).to.be.rejected;
    await expect(token.connect(other).transfer(owner.address, 81n)).to.be
      .rejected;
  });

  it("wraps, approves, transfers and withdraws with backed supply including forced ether", async function () {
    const { ethers, weth, owner, other } = await setup();
    expect(await weth.name()).eq("Open Bounty Wrapped Ether");
    expect(await weth.symbol()).eq("OBWETH");
    await weth.deposit({ value: 1000n });
    await owner.sendTransaction({ to: await weth.getAddress(), value: 100n });
    await weth.approve(other.address, 200n);
    await weth.connect(other).transferFrom(owner.address, other.address, 200n);
    await weth.connect(other).withdraw(100n);
    expect(await weth.balanceOf(other.address)).eq(100n);
    expect(await weth.totalSupply()).eq(1000n);
    await expect(weth.connect(other).withdraw(101n)).to.be.rejected;
    const forced = await ethers.deployContract("ForceEther", [], {
      value: 77n,
    });
    await forced.force(await weth.getAddress());
    expect(await ethers.provider.getBalance(await weth.getAddress())).eq(1077n);
    expect(await weth.totalSupply()).lte(
      await ethers.provider.getBalance(await weth.getAddress()),
    );
  });

  it("rolls back burning when ether transfer fails", async function () {
    const { ethers, weth } = await setup();
    const rejecting = await ethers.deployContract("RejectEther");
    await rejecting.wrap(await weth.getAddress(), { value: 100n });
    await expect(
      rejecting.unwrap(await weth.getAddress(), 100n),
    ).to.be.revertedWithCustomError(weth, "EtherTransferFailed");
    expect(await weth.balanceOf(await rejecting.getAddress())).eq(100n);
    expect(await weth.totalSupply()).eq(100n);
    expect(await ethers.provider.getBalance(await weth.getAddress())).eq(100n);
  });
});

describe("Bounty escrow", function () {
  it("completes an award with multiple contributions, updated submission and mutually exclusive settlement", async function () {
    const f = await setup();
    const {
      escrow,
      owner,
      reviewer,
      funder,
      developer,
      other,
      token,
      submit,
      review,
      networkHelpers,
    } = f;
    await expect(f.create())
      .to.emit(escrow, "BountyCreated")
      .withArgs(
        1n,
        owner.address,
        reviewer.address,
        await token.getAddress(),
        submit,
        review,
        100n,
        "https://github.com/a/b/issues/1",
        "验收说明",
      );

    await expect(
      escrow.connect(other).acceptReview(1),
    ).to.be.revertedWithCustomError(escrow, "Unauthorized");
    await escrow.connect(reviewer).acceptReview(1);
    await expect(escrow.cancelPending(1)).to.be.revertedWithCustomError(
      escrow,
      "InvalidState",
    );
    await escrow.connect(funder).contribute(1, 30n);
    await escrow.connect(funder).contribute(1, 20n);
    await escrow.connect(developer).submitSolution(1, "first");
    await expect(escrow.connect(developer).submitSolution(1, "updated"))
      .to.emit(escrow, "SolutionSubmitted")
      .withArgs(1, developer.address, "updated");
    expect((await escrow.getSubmission(1, developer.address)).prUrl).eq(
      "updated",
    );

    expect(await escrow.getContribution(1, funder.address)).eq(50n);
    await networkHelpers.time.setNextBlockTimestamp(submit);
    await expect(
      escrow.connect(reviewer).selectWinner(1, other.address, PROOF),
    ).to.be.revertedWithCustomError(escrow, "InvalidInput");
    await expect(
      escrow.connect(reviewer).selectWinner(1, developer.address, PROOF),
    )
      .to.emit(escrow, "WinnerSelected")
      .withArgs(1, developer.address, PROOF);
    expect((await escrow.getBounty(1)).mergeProof).eq(PROOF);
    await expect(
      escrow.connect(other).claimReward(1),
    ).to.be.revertedWithCustomError(escrow, "Unauthorized");
    // 两段放款：确认后立即释放首笔（一半），观察期结束前尾款不可领
    await expect(escrow.connect(developer).claimReward(1))
      .to.emit(escrow, "RewardClaimed")
      .withArgs(1, developer.address, 75n);
    expect(await token.balanceOf(developer.address)).eq(75n);
    await expect(
      escrow.connect(developer).claimReward(1),
    ).to.be.revertedWithCustomError(escrow, "InvalidTime");
    await networkHelpers.time.increase(600);
    await expect(escrow.connect(developer).claimReward(1))
      .to.emit(escrow, "RewardClaimed")
      .withArgs(1, developer.address, 75n);
    expect(await token.balanceOf(developer.address)).eq(150n);
    expect((await escrow.getBounty(1)).status).eq(3n);

    await expect(
      escrow.connect(developer).claimReward(1),
    ).to.be.revertedWithCustomError(escrow, "InvalidState");
    await networkHelpers.time.increaseTo(review + 1);
    await expect(escrow.startRefund(1)).to.be.revertedWithCustomError(
      escrow,
      "InvalidState",
    );
    await expect(
      escrow.connect(funder).claimRefund(1),
    ).to.be.revertedWithCustomError(escrow, "InvalidState");
  });

  it("allows creator cancellation and prevents repeat refunds", async function () {
    const { create, escrow, owner, other, token } = await setup();
    await create();
    await expect(
      escrow.connect(other).cancelPending(1),
    ).to.be.revertedWithCustomError(escrow, "Unauthorized");
    await expect(escrow.cancelPending(1))
      .to.emit(escrow, "BountyCancelled")
      .withArgs(1, owner.address);
    await expect(
      escrow.connect(other).claimRefund(1),
    ).to.be.revertedWithCustomError(escrow, "InvalidInput");
    await expect(escrow.claimRefund(1))
      .to.emit(escrow, "RefundClaimed")
      .withArgs(1, owner.address, 100n);
    expect((await escrow.getBounty(1)).status).eq(5n);
    expect(await token.balanceOf(owner.address)).eq(10000n);
    await expect(escrow.claimRefund(1)).to.be.revertedWithCustomError(
      escrow,
      "InvalidState",
    );
  });

  it("allows anyone to cancel an unaccepted bounty exactly at deadline", async function () {
    const { create, escrow, other, submit, networkHelpers } = await setup();
    await create();
    await networkHelpers.time.setNextBlockTimestamp(submit);
    await escrow.connect(other).cancelPending(1);
    expect((await escrow.getBounty(1)).refundableRemaining).eq(100n);
    await escrow.claimRefund(1);
  });

  it("refunds contributors separately only after review deadline and retains unclaimed funds", async function () {
    const f = await setup();
    const { escrow, reviewer, funder, other, token, review, networkHelpers } =
      f;
    await f.create();
    await escrow.connect(reviewer).acceptReview(1);
    await escrow.connect(funder).contribute(1, 40n);
    await escrow.connect(funder).contribute(1, 10n);
    await networkHelpers.time.setNextBlockTimestamp(review - 1);
    await expect(escrow.startRefund(1)).to.be.revertedWithCustomError(
      escrow,
      "InvalidTime",
    );
    await networkHelpers.time.setNextBlockTimestamp(review);
    await expect(escrow.connect(other).startRefund(1))
      .to.emit(escrow, "RefundStarted")
      .withArgs(1, other.address);
    await escrow.connect(funder).claimRefund(1);
    expect((await escrow.getBounty(1)).refundableRemaining).eq(100n);
    expect(await token.balanceOf(await escrow.getAddress())).eq(100n);
    await expect(
      escrow.connect(funder).claimRefund(1),
    ).to.be.revertedWithCustomError(escrow, "InvalidInput");
    await networkHelpers.time.increase(1000000);
    await escrow.claimRefund(1);
    expect((await escrow.getBounty(1)).status).eq(5n);
  });

  it("enforces submission boundary and exact review opening", async function () {
    const f = await setup();
    const { escrow, reviewer, developer, submit, networkHelpers } = f;
    await f.create();
    await escrow.connect(reviewer).acceptReview(1);
    await networkHelpers.time.setNextBlockTimestamp(submit - 2);
    await escrow.connect(developer).submitSolution(1, "pr");
    await networkHelpers.time.setNextBlockTimestamp(submit - 1);
    await expect(
      escrow.connect(reviewer).selectWinner(1, developer.address, PROOF),
    ).to.be.revertedWithCustomError(escrow, "InvalidTime");
    await networkHelpers.time.setNextBlockTimestamp(submit);
    await expect(
      escrow.connect(developer).submitSolution(1, "late"),
    ).to.be.revertedWithCustomError(escrow, "InvalidTime");
    await expect(escrow.contribute(1, 1)).to.be.revertedWithCustomError(
      escrow,
      "InvalidTime",
    );
    await escrow.connect(reviewer).selectWinner(1, developer.address, PROOF);
  });

  it("rejects review at its deadline and permits refund after it", async function () {
    const f = await setup();
    const { escrow, reviewer, developer, review, networkHelpers } = f;
    await f.create();
    await escrow.connect(reviewer).acceptReview(1);
    await escrow.connect(developer).submitSolution(1, "pr");
    await networkHelpers.time.setNextBlockTimestamp(review);
    await expect(
      escrow.connect(reviewer).selectWinner(1, developer.address, PROOF),
    ).to.be.revertedWithCustomError(escrow, "InvalidTime");
    await escrow.startRefund(1);
  });

  it("accepts review just before submission deadline and rejects at or after", async function () {
    const f = await setup();
    const { escrow, reviewer, submit, networkHelpers } = f;
    await f.create();
    await f.create();
    await f.create();
    await networkHelpers.time.setNextBlockTimestamp(submit - 1);
    await escrow.connect(reviewer).acceptReview(1);
    await networkHelpers.time.setNextBlockTimestamp(submit);
    await expect(
      escrow.connect(reviewer).acceptReview(2),
    ).to.be.revertedWithCustomError(escrow, "InvalidTime");
    await expect(
      escrow.connect(reviewer).acceptReview(3),
    ).to.be.revertedWithCustomError(escrow, "InvalidTime");
  });

  it("validates text byte lengths, asset, addresses, amounts, deadlines and missing ids", async function () {
    const f = await setup();
    const { escrow, token, reviewer, other, submit, review, ethers } = f;
    const address = await token.getAddress();
    await expect(
      escrow.createBounty("", "", reviewer.address, address, submit, review, 1),
    ).to.be.revertedWithCustomError(escrow, "InvalidInput");
    await expect(
      f.create(token, "中".repeat(342)),
    ).to.be.revertedWithCustomError(escrow, "InvalidInput");
    await expect(
      f.create(token, "", "x".repeat(513)),
    ).to.be.revertedWithCustomError(escrow, "InvalidInput");
    await expect(
      escrow.createBounty(
        "x",
        "",
        ethers.ZeroAddress,
        address,
        submit,
        review,
        1,
      ),
    ).to.be.revertedWithCustomError(escrow, "InvalidInput");
    await expect(
      escrow.createBounty(
        "x",
        "",
        reviewer.address,
        other.address,
        submit,
        review,
        1,
      ),
    ).to.be.revertedWithCustomError(escrow, "InvalidInput");
    await expect(
      escrow.createBounty(
        "x",
        "",
        reviewer.address,
        address,
        submit,
        review,
        0,
      ),
    ).to.be.revertedWithCustomError(escrow, "InvalidInput");
    await expect(
      escrow.createBounty(
        "x",
        "",
        reviewer.address,
        address,
        submit,
        submit,
        1,
      ),
    ).to.be.revertedWithCustomError(escrow, "InvalidTime");
    await expect(escrow.getBounty(0)).to.be.revertedWithCustomError(
      escrow,
      "NotFound",
    );
    await f.create(token, "a".repeat(1024), "x".repeat(512));
    await escrow.connect(reviewer).acceptReview(1);
    await expect(escrow.submitSolution(1, "")).to.be.revertedWithCustomError(
      escrow,
      "InvalidInput",
    );
    await expect(
      escrow.submitSolution(1, "x".repeat(513)),
    ).to.be.revertedWithCustomError(escrow, "InvalidInput");
    await escrow.submitSolution(1, "x".repeat(512));
  });

  it("isolates multiple bounties and assets while retaining unclaimed rewards", async function () {
    const f = await setup();
    const {
      escrow,
      weth,
      token,
      owner,
      reviewer,
      developer,
      submit,
      review,
      networkHelpers,
      ethers,
    } = f;
    await weth.deposit({ value: 300n });
    await weth.approve(await escrow.getAddress(), 300n);
    await f.create();
    await f.create(weth);
    await f.create(token);
    for (const id of [1, 2, 3]) await escrow.connect(reviewer).acceptReview(id);
    await escrow.connect(developer).submitSolution(1, "pr");
    await networkHelpers.time.setNextBlockTimestamp(submit);
    await escrow.connect(reviewer).selectWinner(1, developer.address, PROOF);
    await networkHelpers.time.setNextBlockTimestamp(review);
    await escrow.startRefund(2);
    await escrow.startRefund(3);
    await escrow.claimRefund(2);
    expect(await weth.balanceOf(owner.address)).eq(300n);
    expect(await token.balanceOf(await escrow.getAddress())).eq(200n);
    await escrow.claimRefund(3);
    expect(await token.balanceOf(await escrow.getAddress())).eq(100n);
    await networkHelpers.time.increase(1000000);
    expect((await escrow.getBounty(1)).status).eq(2n);
    await escrow.connect(developer).claimReward(1);
    expect(await token.balanceOf(await escrow.getAddress())).eq(50n);
    await escrow.connect(developer).claimReward(1);
    expect((await escrow.getBounty(1)).status).eq(3n);
    expect(await token.balanceOf(await escrow.getAddress())).eq(0n);
    expect(await ethers.provider.getBalance(await weth.getAddress())).eq(
      await weth.totalSupply(),
    );
  });

  it("rolls back failed incoming and outgoing transfers and blocks token reentry", async function () {
    const f = await setup(true);
    const { escrow, token, reviewer, developer, submit, networkHelpers } = f;
    await token.configure(true, ethersZero(f), "0x");
    await expect(f.create()).to.be.rejected;
    expect(await escrow.bountyCount()).eq(0n);
    await token.configure(false, ethersZero(f), "0x");
    await f.create();
    await escrow.connect(reviewer).acceptReview(1);
    await escrow.connect(developer).submitSolution(1, "pr");
    await networkHelpers.time.setNextBlockTimestamp(submit);
    await escrow.connect(reviewer).selectWinner(1, developer.address, PROOF);
    await token.configure(true, ethersZero(f), "0x");
    await expect(escrow.connect(developer).claimReward(1)).to.be.rejected;
    expect((await escrow.getBounty(1)).status).eq(2n);
    expect(await token.balanceOf(await escrow.getAddress())).eq(100n);
    const payload = escrow.interface.encodeFunctionData("claimReward", [1]);
    await token.configure(false, await escrow.getAddress(), payload);
    await escrow.connect(developer).claimReward(1);
    expect(await token.reentrySucceeded()).eq(false);
    expect(await token.balanceOf(developer.address)).eq(50n);
    await networkHelpers.time.increase(600);
    await escrow.connect(developer).claimReward(1);
    expect(await token.balanceOf(developer.address)).eq(100n);
  });

  it("rolls back a failed refund without consuming the claimant balance", async function () {
    const f = await setup(true);
    const { escrow, token } = f;
    await f.create();
    await escrow.cancelPending(1);
    await token.configure(true, ethersZero(f), "0x");
    await expect(escrow.claimRefund(1)).to.be.rejected;
    expect(await escrow.getContribution(1, f.owner.address)).eq(100n);
    expect((await escrow.getBounty(1)).refundableRemaining).eq(100n);
    await token.configure(false, ethersZero(f), "0x");
    await escrow.claimRefund(1);
  });

  it("rolls back a failed additional contribution", async function () {
    const f = await setup(true);
    const { escrow, token, reviewer, funder } = f;
    await f.create();
    await escrow.connect(reviewer).acceptReview(1);
    await token.configure(true, ethersZero(f), "0x");
    await expect(escrow.connect(funder).contribute(1, 25n)).to.be.rejected;
    expect(await escrow.getContribution(1, funder.address)).eq(0n);
    expect((await escrow.getBounty(1)).poolTotal).eq(100n);
    expect(await token.balanceOf(await escrow.getAddress())).eq(100n);
  });

  it("permits contributions just before submission deadline and rejects them at and after it", async function () {
    const f = await setup();
    const { escrow, reviewer, funder, submit, networkHelpers } = f;
    await f.create();
    await escrow.connect(reviewer).acceptReview(1);
    await networkHelpers.time.setNextBlockTimestamp(submit - 1);
    await escrow.connect(funder).contribute(1, 1n);
    await networkHelpers.time.setNextBlockTimestamp(submit);
    await expect(
      escrow.connect(funder).contribute(1, 1n),
    ).to.be.revertedWithCustomError(escrow, "InvalidTime");
    await expect(
      escrow.connect(funder).contribute(1, 1n),
    ).to.be.revertedWithCustomError(escrow, "InvalidTime");
    expect(await escrow.getContribution(1, funder.address)).eq(1n);
  });

  it("allows a submitted winner at the final review second, but only by the reviewer", async function () {
    const f = await setup();
    const {
      escrow,
      reviewer,
      developer,
      other,
      submit,
      review,
      networkHelpers,
    } = f;
    await f.create();
    await escrow.connect(reviewer).acceptReview(1);
    await escrow.connect(developer).submitSolution(1, "pr");
    await networkHelpers.time.setNextBlockTimestamp(submit);
    await expect(
      escrow.connect(other).selectWinner(1, developer.address, PROOF),
    ).to.be.revertedWithCustomError(escrow, "Unauthorized");
    await networkHelpers.time.setNextBlockTimestamp(review - 1);
    await escrow.connect(reviewer).selectWinner(1, developer.address, PROOF);
    expect((await escrow.getBounty(1)).winner).eq(developer.address);
  });

  it("reconstructs the latest submission and contributions from emitted logs", async function () {
    const f = await setup();
    const { escrow, owner, reviewer, funder, developer } = f;
    await f.create();
    await escrow.connect(reviewer).acceptReview(1);
    await escrow.connect(funder).contribute(1, 20n);
    await escrow.connect(funder).contribute(1, 30n);
    await escrow.connect(developer).submitSolution(1, "old");
    await escrow.connect(developer).submitSolution(1, "new");
    const created = await escrow.queryFilter(escrow.filters.BountyCreated());
    const funded = await escrow.queryFilter(escrow.filters.Contributed());
    const submitted = await escrow.queryFilter(
      escrow.filters.SolutionSubmitted(),
    );
    expect(created[0].args.creator).eq(owner.address);
    expect(created[0].args.acceptanceCriteria).eq("验收说明");
    expect(funded.reduce((sum, event) => sum + event.args.amount, 0n)).eq(
      await escrow.getContribution(1, funder.address),
    );
    expect(submitted.at(-1)!.args.prUrl).eq(
      (await escrow.getSubmission(1, developer.address)).prUrl,
    );
  });

  it("records creation gas for typical and maximum acceptance text", async function () {
    const f = await setup();
    const typical = await (
      await f.create(f.token, "修复问题并通过现有测试")
    ).wait();
    const maximum = await (await f.create(f.token, "a".repeat(1024))).wait();
    console.log(
      `    creation gas: typical=${typical!.gasUsed} maximum=${maximum!.gasUsed}`,
    );
    expect(maximum!.gasUsed).greaterThan(typical!.gasUsed);
  });

  it("rejects self-review at creation and self-selection by the reviewer", async function () {
    const f = await setup();
    const { escrow, owner, reviewer, token, submit, networkHelpers } = f;
    await expect(
      escrow.createBounty(
        "x",
        "",
        owner.address,
        await token.getAddress(),
        submit,
        f.review,
        1,
      ),
    ).to.be.revertedWithCustomError(escrow, "InvalidInput");
    await f.create();
    await escrow.connect(reviewer).acceptReview(1);
    await escrow.connect(reviewer).submitSolution(1, "self");
    await networkHelpers.time.setNextBlockTimestamp(submit);
    await expect(
      escrow.connect(reviewer).selectWinner(1, reviewer.address, PROOF),
    ).to.be.revertedWithCustomError(escrow, "InvalidInput");
  });

  it("requires a non-zero merge proof when confirming the winner", async function () {
    const f = await setup();
    const { escrow, reviewer, developer, submit, networkHelpers } = f;
    await f.create();
    await escrow.connect(reviewer).acceptReview(1);
    await escrow.connect(developer).submitSolution(1, "pr");
    await networkHelpers.time.setNextBlockTimestamp(submit);
    await expect(
      escrow.connect(reviewer).selectWinner(1, developer.address, ZERO_PROOF),
    ).to.be.revertedWithCustomError(escrow, "InvalidInput");
  });

  it("challenges freeze the tail and refund it to contributors without rounding dust", async function () {
    const f = await setup();
    const { escrow, owner, reviewer, funder, developer, token, submit, networkHelpers } =
      f;
    await f.create();
    await escrow.connect(reviewer).acceptReview(1);
    await escrow.connect(funder).contribute(1, 40n);
    await escrow.connect(developer).submitSolution(1, "pr");
    await networkHelpers.time.setNextBlockTimestamp(submit);
    await escrow.connect(reviewer).selectWinner(1, developer.address, PROOF);
    // 两段放款：首笔 70（池 140）
    await escrow.connect(developer).claimReward(1);
    expect(await token.balanceOf(developer.address)).eq(70n);
    // 观察期内出资人异议：40 票未过半 → 仍 Selected；重复投票被拒
    await expect(escrow.connect(funder).challenge(1))
      .to.emit(escrow, "ChallengeVoted")
      .withArgs(1, funder.address, 40n);
    expect((await escrow.getBounty(1)).status).eq(2n);
    await expect(
      escrow.connect(funder).challenge(1),
    ).to.be.revertedWithCustomError(escrow, "InvalidState");
    // 发起人补投 100 票 → 140 > 70 → 异议成立，冻结 70
    await expect(escrow.challenge(1))
      .to.emit(escrow, "WinnerChallenged")
      .withArgs(1, 140n);
    expect((await escrow.getBounty(1)).status).eq(6n);
    expect((await escrow.getBounty(1)).refundableRemaining).eq(70n);
    // 尾款冻结：获奖者不可再领
    await expect(
      escrow.connect(developer).claimReward(1),
    ).to.be.revertedWithCustomError(escrow, "InvalidTime");
    // 出资人按剩余比例取回：funder 40/140 → 20
    await expect(escrow.connect(funder).claimChallengeRefund(1))
      .to.emit(escrow, "ChallengeClaimed")
      .withArgs(1, funder.address, 20n);
    expect(await token.balanceOf(funder.address)).eq(9980n);
    await expect(
      escrow.connect(funder).claimChallengeRefund(1),
    ).to.be.revertedWithCustomError(escrow, "InvalidInput");
    // 发起人领取剩余 50 → 精确清零 → Refunded
    await expect(escrow.claimChallengeRefund(1))
      .to.emit(escrow, "ChallengeClaimed")
      .withArgs(1, owner.address, 50n);
    expect((await escrow.getBounty(1)).status).eq(5n);
    expect(await token.balanceOf(await escrow.getAddress())).eq(0n);
  });

  it("rejects challenges outside the observation window and by non-contributors", async function () {
    const f = await setup();
    const { escrow, reviewer, developer, other, submit, networkHelpers } = f;
    await f.create();
    await escrow.connect(reviewer).acceptReview(1);
    await expect(
      escrow.challenge(1),
    ).to.be.revertedWithCustomError(escrow, "InvalidState");
    await escrow.connect(developer).submitSolution(1, "pr");
    await networkHelpers.time.setNextBlockTimestamp(submit);
    await escrow.connect(reviewer).selectWinner(1, developer.address, PROOF);
    await expect(
      escrow.connect(other).challenge(1),
    ).to.be.revertedWithCustomError(escrow, "InvalidInput");
    await networkHelpers.time.increase(600);
    await expect(
      escrow.challenge(1),
    ).to.be.revertedWithCustomError(escrow, "InvalidTime");
  });
});

function ethersZero(f: Awaited<ReturnType<typeof setup>>) {
  return f.ethers.ZeroAddress;
}
