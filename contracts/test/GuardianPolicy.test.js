import { expect } from "chai";
import hre from "hardhat";

const { ethers } = hre;

describe("GuardianPolicy", function () {
  let guardianPolicy, mockSmartAccount;
  let owner, delegate, stranger;

  const ONE_ETH  = ethers.parseEther("1");
  const HALF_ETH = ethers.parseEther("0.5");
  const PT1_ETH  = ethers.parseEther("0.1");

  beforeEach(async function () {
    [owner, delegate, stranger] = await ethers.getSigners();

    const GP  = await ethers.getContractFactory("GuardianPolicy");
    guardianPolicy = await GP.deploy();

    const MSA = await ethers.getContractFactory("MockSmartAccount");
    mockSmartAccount = await MSA.deploy(owner.address);

    // Fund the smart account so it can execute transfers
    await owner.sendTransaction({
      to: await mockSmartAccount.getAddress(),
      value: ONE_ETH,
    });
  });

  // -------------------------------------------------------
  // Policy creation
  // -------------------------------------------------------

  describe("createPolicy", function () {
    it("stores correct parameters", async function () {
      const tx = await guardianPolicy.createPolicy(
        await mockSmartAccount.getAddress(),
        delegate.address,
        HALF_ETH,
        PT1_ETH,
        [],
        0
      );
      const receipt = await tx.wait();
      const event = receipt.logs
        .map((l) => { try { return guardianPolicy.interface.parseLog(l); } catch { return null; } })
        .find((e) => e?.name === "PolicyCreated");

      expect(event).to.not.be.undefined;
      const policyId = event.args.policyId;

      const policy = await guardianPolicy.getPolicy(policyId);
      expect(policy.owner).to.equal(owner.address);
      expect(policy.delegate).to.equal(delegate.address);
      expect(policy.dailyLimitWei).to.equal(HALF_ETH);
      expect(policy.perTxLimitWei).to.equal(PT1_ETH);
      expect(policy.active).to.be.true;
    });

    it("reverts when perTxLimit exceeds dailyLimit", async function () {
      await expect(
        guardianPolicy.createPolicy(
          await mockSmartAccount.getAddress(),
          delegate.address,
          PT1_ETH,   // daily  = 0.1
          HALF_ETH,  // perTx  = 0.5  -> invalid
          [],
          0
        )
      ).to.be.revertedWithCustomError(guardianPolicy, "InvalidPolicy");
    });

    it("reverts on zero delegate address", async function () {
      await expect(
        guardianPolicy.createPolicy(
          await mockSmartAccount.getAddress(),
          ethers.ZeroAddress,
          HALF_ETH,
          PT1_ETH,
          [],
          0
        )
      ).to.be.revertedWithCustomError(guardianPolicy, "InvalidPolicy");
    });

    it("indexes policyId under owner", async function () {
      await guardianPolicy.createPolicy(
        await mockSmartAccount.getAddress(), delegate.address, HALF_ETH, PT1_ETH, [], 0
      );
      const ids = await guardianPolicy.getOwnerPolicies(owner.address);
      expect(ids.length).to.equal(1);
    });
  });

  // -------------------------------------------------------
  // Policy revocation / pause
  // -------------------------------------------------------

  describe("revokePolicy", function () {
    let policyId;

    beforeEach(async function () {
      const tx = await guardianPolicy.createPolicy(
        await mockSmartAccount.getAddress(), delegate.address, HALF_ETH, PT1_ETH, [], 0
      );
      const receipt = await tx.wait();
      policyId = receipt.logs
        .map((l) => { try { return guardianPolicy.interface.parseLog(l); } catch { return null; } })
        .find((e) => e?.name === "PolicyCreated").args.policyId;
    });

    it("owner can revoke", async function () {
      await guardianPolicy.revokePolicy(policyId);
      expect((await guardianPolicy.getPolicy(policyId)).active).to.be.false;
    });

    it("non-owner cannot revoke", async function () {
      await expect(
        guardianPolicy.connect(stranger).revokePolicy(policyId)
      ).to.be.revertedWithCustomError(guardianPolicy, "NotOwner");
    });

    it("isPolicyValid returns false after revoke", async function () {
      await guardianPolicy.revokePolicy(policyId);
      expect(await guardianPolicy.isPolicyValid(policyId)).to.be.false;
    });
  });

  // -------------------------------------------------------
  // Agent execution guards
  // -------------------------------------------------------

  describe("executeWithinPolicy guards", function () {
    let policyId;

    beforeEach(async function () {
      const tx = await guardianPolicy.createPolicy(
        await mockSmartAccount.getAddress(), delegate.address, HALF_ETH, PT1_ETH, [], 0
      );
      const receipt = await tx.wait();
      policyId = receipt.logs
        .map((l) => { try { return guardianPolicy.interface.parseLog(l); } catch { return null; } })
        .find((e) => e?.name === "PolicyCreated").args.policyId;
    });

    it("rejects calls from non-delegate", async function () {
      await expect(
        guardianPolicy.connect(stranger).executeWithinPolicy(
          policyId, stranger.address, 0, "0x", "test"
        )
      ).to.be.revertedWithCustomError(guardianPolicy, "NotDelegate");
    });

    it("rejects value above per-tx limit", async function () {
      const overLimit = HALF_ETH + 1n;
      await expect(
        guardianPolicy.connect(delegate).executeWithinPolicy(
          policyId, stranger.address, overLimit, "0x", "over limit"
        )
      ).to.be.revertedWithCustomError(guardianPolicy, "PerTxLimitExceeded");
    });

    it("rejects call to non-allowlisted target when allowlist is set", async function () {
      const tx = await guardianPolicy.createPolicy(
        await mockSmartAccount.getAddress(),
        delegate.address,
        HALF_ETH,
        PT1_ETH,
        [owner.address],   // only owner.address allowed
        0
      );
      const receipt = await tx.wait();
      const restrictedId = receipt.logs
        .map((l) => { try { return guardianPolicy.interface.parseLog(l); } catch { return null; } })
        .find((e) => e?.name === "PolicyCreated").args.policyId;

      await expect(
        guardianPolicy.connect(delegate).executeWithinPolicy(
          restrictedId, stranger.address, 0, "0x", "wrong target"
        )
      ).to.be.revertedWithCustomError(guardianPolicy, "TargetNotAllowed");
    });

    it("rejects on inactive policy", async function () {
      await guardianPolicy.revokePolicy(policyId);
      await expect(
        guardianPolicy.connect(delegate).executeWithinPolicy(
          policyId, stranger.address, 0, "0x", "inactive"
        )
      ).to.be.revertedWithCustomError(guardianPolicy, "PolicyInactive");
    });
  });

  // -------------------------------------------------------
  // Budget tracking
  // -------------------------------------------------------

  describe("budget tracking", function () {
    let policyId;

    beforeEach(async function () {
      const tx = await guardianPolicy.createPolicy(
        await mockSmartAccount.getAddress(), delegate.address, HALF_ETH, PT1_ETH, [], 0
      );
      const receipt = await tx.wait();
      policyId = receipt.logs
        .map((l) => { try { return guardianPolicy.interface.parseLog(l); } catch { return null; } })
        .find((e) => e?.name === "PolicyCreated").args.policyId;
    });

    it("reports full daily budget before any execution", async function () {
      const remaining = await guardianPolicy.getRemainingDailyBudget(policyId);
      expect(remaining).to.equal(HALF_ETH);
    });

    it("isPolicyValid is true for a fresh active policy", async function () {
      expect(await guardianPolicy.isPolicyValid(policyId)).to.be.true;
    });
  });

  // -------------------------------------------------------
  // View helpers
  // -------------------------------------------------------

  describe("view functions", function () {
    it("getOwnerPolicies returns all policy IDs for owner", async function () {
      // Create two policies
      await guardianPolicy.createPolicy(
        await mockSmartAccount.getAddress(), delegate.address, HALF_ETH, PT1_ETH, [], 0
      );
      await guardianPolicy.createPolicy(
        await mockSmartAccount.getAddress(), delegate.address, PT1_ETH, PT1_ETH, [], 0
      );
      const ids = await guardianPolicy.getOwnerPolicies(owner.address);
      expect(ids.length).to.equal(2);
    });

    it("getExecutions returns empty array before any execution", async function () {
      const tx = await guardianPolicy.createPolicy(
        await mockSmartAccount.getAddress(), delegate.address, HALF_ETH, PT1_ETH, [], 0
      );
      const receipt = await tx.wait();
      const policyId = receipt.logs
        .map((l) => { try { return guardianPolicy.interface.parseLog(l); } catch { return null; } })
        .find((e) => e?.name === "PolicyCreated").args.policyId;

      const execs = await guardianPolicy.getExecutions(policyId);
      expect(execs.length).to.equal(0);
    });
  });
});
