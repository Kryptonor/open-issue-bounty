import { expect } from "chai";
import { network } from "hardhat";
import { describe, it } from "mocha";

describe("EnvironmentCheck", function () {
  it("deploys and reads a value", async function () {
    const { ethers } = await network.create();
    const contract = await ethers.deployContract("EnvironmentCheck");
    expect(await contract.value()).to.equal(42n);
  });
});
