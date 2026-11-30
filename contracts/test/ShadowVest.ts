import { FhevmType } from "@fhevm/hardhat-plugin";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { expect } from "chai";
import { ContractTransactionResponse } from "ethers";
import { ethers, fhevm } from "hardhat";

import type { ConfidentialWrappedToken, MockERC20, ShadowVestingFactory, ShadowVestingWallet } from "../types";

// ---------- 常量：精度换算 ----------
const UNDERLYING_DECIMALS = 18n;
const CONF_DECIMALS = 6n;
const RATE = 10n ** (UNDERLYING_DECIMALS - CONF_DECIMALS); // 1e12
const ALLOCATION_CONF = ethers.parseUnits("1000", 6); // 1000 cDEMO = 1_000_000_000
const TREASURY_UNDERLYING = ethers.parseUnits("10000", 18); // 项目方金库：10000 DEMO 全部包装
const TREASURY_CONF = ethers.parseUnits("10000", 6);

const START_DELAY = 60;
const DURATION = 3600;

// ---------- 工具 ----------
const coder = ethers.AbiCoder.defaultAbiCoder();
function initArgs(
  beneficiary: string,
  start: number,
  duration: number,
  cliff: number,
  revoker: string,
  auditor: string = ethers.ZeroAddress,
): string {
  return coder.encode(
    ["address", "uint48", "uint48", "uint48", "address", "address"],
    [beneficiary, start, duration, cliff, revoker, auditor],
  );
}

async function decrypt64(handle: string, contract: string, signer: HardhatEthersSigner): Promise<bigint> {
  if (handle === ethers.ZeroHash) return 0n;
  return fhevm.userDecryptEuint(FhevmType.euint64, handle, contract, signer);
}

async function decrypt128(handle: string, contract: string, signer: HardhatEthersSigner): Promise<bigint> {
  if (handle === ethers.ZeroHash) return 0n;
  return fhevm.userDecryptEuint(FhevmType.euint128, handle, contract, signer);
}

async function expectDecryptToFail(fn: () => Promise<unknown>) {
  let failed = false;
  try {
    await fn();
  } catch {
    failed = true;
  }
  expect(failed, "未授权地址不应能解密该句柄").to.equal(true);
}

/** 从交易回执里取 VestingRevoked 事件的 returnedAmount 句柄 */
async function revokedHandle(vesting: ShadowVestingWallet, tx: ContractTransactionResponse): Promise<string> {
  const receipt = await tx.wait();
  for (const log of receipt!.logs) {
    const parsed = vesting.interface.parseLog(log);
    if (parsed?.name === "VestingRevoked") return parsed.args.returnedAmount as string;
  }
  throw new Error("VestingRevoked event not found");
}

// ---------- Fixture ----------
async function deployFixture() {
  const [project, alice, bob, carol, dave, auditor] = await ethers.getSigners(); // 项目方 / 受益人 / 攻击者 / 其他受益人 / 审计员

  const underlying = (await ethers.deployContract("MockERC20", ["Demo Token", "DEMO"])) as unknown as MockERC20;
  const cToken = (await ethers.deployContract("ConfidentialWrappedToken", [
    await underlying.getAddress(),
    "Confidential DEMO",
    "cDEMO",
    "",
  ])) as unknown as ConfidentialWrappedToken;
  const cTokenAddr = await cToken.getAddress();

  const factory = (await ethers.deployContract("ShadowVestingFactory")) as unknown as ShadowVestingFactory;
  const factoryAddr = await factory.getAddress();

  // 项目方：铸造 -> 全部包装进自己的保密余额 -> 授权工厂为 operator
  await underlying.mint(project.address, TREASURY_UNDERLYING);
  await underlying.connect(project).approve(cTokenAddr, TREASURY_UNDERLYING);
  await cToken.connect(project).wrap(project.address, TREASURY_UNDERLYING);
  await cToken.connect(project).setOperator(factoryAddr, (await time.latest()) + 7 * 24 * 3600);

  /** 批量创建 + 加密注资；返回钱包地址 */
  async function createAndFund(
    plans: { beneficiary: string; amount: bigint; cliff?: number; revoker?: string; auditor?: string; start: number }[],
    sender: HardhatEthersSigner = project,
  ) {
    const input = fhevm.createEncryptedInput(factoryAddr, sender.address);
    for (const p of plans) input.add64(p.amount);
    const enc = await input.encrypt();
    const vestingPlans = plans.map((p, i) => ({
      encryptedAmount: enc.handles[i],
      initArgs: initArgs(
        p.beneficiary,
        p.start,
        DURATION,
        p.cliff ?? 0,
        p.revoker ?? project.address,
        p.auditor ?? auditor.address,
      ),
    }));
    const wallets: string[] = [];
    for (const vp of vestingPlans) wallets.push(await factory.predictVestingWalletConfidential(vp.initArgs));
    const tx = factory.connect(sender).batchCreateAndFund(cTokenAddr, vestingPlans, enc.inputProof);
    await (await tx).wait();
    return wallets;
  }

  async function walletAt(addr: string) {
    return (await ethers.getContractAt("ShadowVestingWallet", addr)) as unknown as ShadowVestingWallet;
  }

  const start = (await time.latest()) + START_DELAY;
  const [vestingAddr] = await createAndFund([{ beneficiary: alice.address, amount: ALLOCATION_CONF, start }]);
  const vesting = await walletAt(vestingAddr);

  return {
    project, alice, bob, carol, dave, auditor,
    underlying, cToken, cTokenAddr, factory, factoryAddr,
    vesting, vestingAddr, start, createAndFund, walletAt,
  };
}

describe("ShadowVest：Wrapper + 工厂批量 + 保密 Vesting", function () {
  let f: Awaited<ReturnType<typeof deployFixture>>;

  beforeEach(async function () {
    if (!fhevm.isMock) {
      console.warn("本测试依赖 FHEVM mock 环境与时间推进，不能在 Sepolia 上运行");
      this.skip();
    }
    f = await deployFixture();
  });

  // ============ 0. 包装与精度 ============
  describe("0. 包装与 6 位精度换算", function () {
    it("18 位底层 => 保密代币 6 位，rate = 1e12", async function () {
      expect(await f.cToken.decimals()).to.equal(Number(CONF_DECIMALS));
      expect(await f.cToken.rate()).to.equal(RATE);
    });

    it("底层代币锁在包装合约中，推断供应量 = 10000 * 1e6", async function () {
      expect(await f.underlying.balanceOf(f.cTokenAddr)).to.equal(TREASURY_UNDERLYING);
      expect(await f.cToken.inferredTotalSupply()).to.equal(TREASURY_CONF);
    });

    it("不足 rate 的零头不会被转入", async function () {
      const dust = RATE + 123n;
      await f.underlying.mint(f.bob.address, dust);
      await f.underlying.connect(f.bob).approve(f.cTokenAddr, dust);
      await f.cToken.connect(f.bob).wrap(f.bob.address, dust);
      expect(await f.underlying.balanceOf(f.bob.address)).to.equal(123n);
      const h = await f.cToken.confidentialBalanceOf(f.bob.address);
      expect(await decrypt64(h, f.cTokenAddr, f.bob)).to.equal(1n);
    });

    it("注资后项目方金库减少 1000，且项目方 / 受益人都不能解密钱包余额（暗箱）", async function () {
      const treasury = await f.cToken.confidentialBalanceOf(f.project.address);
      expect(await decrypt64(treasury, f.cTokenAddr, f.project)).to.equal(TREASURY_CONF - ALLOCATION_CONF);

      const h = await f.cToken.confidentialBalanceOf(f.vestingAddr);
      expect(h).to.not.equal(ethers.ZeroHash);
      await expectDecryptToFail(() => decrypt64(h, f.cTokenAddr, f.project));
      await expectDecryptToFail(() => decrypt64(h, f.cTokenAddr, f.alice));
    });
  });

  // ============ 1. 线性释放 ============
  describe("1. 时间推进后的线性释放", function () {
    it("开始前 release：受益人收到 0", async function () {
      await f.vesting.release(f.cTokenAddr);
      const h = await f.cToken.confidentialBalanceOf(f.alice.address);
      expect(await decrypt64(h, f.cTokenAddr, f.alice)).to.equal(0n);
    });

    it("中点 release：受益人收到一半，released() 受益人可解密", async function () {
      await time.setNextBlockTimestamp(f.start + DURATION / 2);
      await f.vesting.connect(f.alice).release(f.cTokenAddr);
      const bal = await f.cToken.confidentialBalanceOf(f.alice.address);
      expect(await decrypt64(bal, f.cTokenAddr, f.alice)).to.equal(ALLOCATION_CONF / 2n);
      const rel = await f.vesting.released(f.cTokenAddr);
      expect(await decrypt128(rel, f.vestingAddr, f.alice)).to.equal(ALLOCATION_CONF / 2n);
    });

    it("分两次领取（1/4 + 3/4 时点）累计 = 3/4", async function () {
      await time.setNextBlockTimestamp(f.start + DURATION / 4);
      await f.vesting.release(f.cTokenAddr);
      await time.setNextBlockTimestamp(f.start + (DURATION * 3) / 4);
      await f.vesting.release(f.cTokenAddr);
      const bal = await f.cToken.confidentialBalanceOf(f.alice.address);
      expect(await decrypt64(bal, f.cTokenAddr, f.alice)).to.equal((ALLOCATION_CONF * 3n) / 4n);
    });

    it("结束后 release 全部；再次 release 不会多发", async function () {
      await time.increaseTo(f.start + DURATION + 1);
      await f.vesting.release(f.cTokenAddr);
      await f.vesting.release(f.cTokenAddr);
      const bal = await f.cToken.confidentialBalanceOf(f.alice.address);
      expect(await decrypt64(bal, f.cTokenAddr, f.alice)).to.equal(ALLOCATION_CONF);
    });
  });

  // ============ 2. 受益人快照 ============
  describe("2. 受益人快照", function () {
    it("1/4 时点快照：总额 / 已解锁 / 可领取", async function () {
      await time.setNextBlockTimestamp(f.start + DURATION / 4);
      await f.vesting.connect(f.alice).snapshot(f.cTokenAddr);
      const s = await f.vesting.snapshotOf(f.cTokenAddr);
      expect(await decrypt128(s.totalAllocation, f.vestingAddr, f.alice)).to.equal(ALLOCATION_CONF);
      expect(await decrypt128(s.vested, f.vestingAddr, f.alice)).to.equal(ALLOCATION_CONF / 4n);
      expect(await decrypt128(s.releasable_, f.vestingAddr, f.alice)).to.equal(ALLOCATION_CONF / 4n);
      expect(s.timestamp).to.equal(BigInt(f.start + DURATION / 4));
    });

    it("领取一半后，3/4 时点快照的可领取 = 1/4（FHE.select 分支）", async function () {
      await time.setNextBlockTimestamp(f.start + DURATION / 2);
      await f.vesting.release(f.cTokenAddr);
      await time.setNextBlockTimestamp(f.start + (DURATION * 3) / 4);
      await f.vesting.connect(f.alice).snapshot(f.cTokenAddr);
      const s = await f.vesting.snapshotOf(f.cTokenAddr);
      expect(await decrypt128(s.vested, f.vestingAddr, f.alice)).to.equal((ALLOCATION_CONF * 3n) / 4n);
      expect(await decrypt128(s.releasable_, f.vestingAddr, f.alice)).to.equal(ALLOCATION_CONF / 4n);
    });

    it("开始前快照：可领取 = 0，总额 = 1000", async function () {
      await f.vesting.connect(f.alice).snapshot(f.cTokenAddr);
      const s = await f.vesting.snapshotOf(f.cTokenAddr);
      expect(await decrypt128(s.releasable_, f.vestingAddr, f.alice)).to.equal(0n);
      expect(await decrypt128(s.totalAllocation, f.vestingAddr, f.alice)).to.equal(ALLOCATION_CONF);
    });
  });

  // ============ 3. 越权 ============
  describe("3. 越权 / 未授权访问受限", function () {
    it("非受益人调用 snapshot() 被拒绝", async function () {
      await expect(f.vesting.connect(f.bob).snapshot(f.cTokenAddr))
        .to.be.revertedWithCustomError(f.vesting, "ShadowVestingUnauthorizedViewer")
        .withArgs(f.bob.address);
    });

    it("攻击者代调 release()：代币只进受益人账户", async function () {
      await time.increaseTo(f.start + DURATION + 1);
      await f.vesting.connect(f.bob).release(f.cTokenAddr);
      const aliceBal = await f.cToken.confidentialBalanceOf(f.alice.address);
      expect(await decrypt64(aliceBal, f.cTokenAddr, f.alice)).to.equal(ALLOCATION_CONF);
      expect(await f.cToken.confidentialBalanceOf(f.bob.address)).to.equal(ethers.ZeroHash);
    });

    it("攻击者和项目方都不能解密受益人余额 / released / 快照", async function () {
      await time.setNextBlockTimestamp(f.start + DURATION / 2);
      await f.vesting.release(f.cTokenAddr);
      await f.vesting.connect(f.alice).snapshot(f.cTokenAddr);
      const aliceBal = await f.cToken.confidentialBalanceOf(f.alice.address);
      const rel = await f.vesting.released(f.cTokenAddr);
      const s = await f.vesting.snapshotOf(f.cTokenAddr);
      for (const outsider of [f.bob, f.project]) {
        await expectDecryptToFail(() => decrypt64(aliceBal, f.cTokenAddr, outsider));
        await expectDecryptToFail(() => decrypt128(rel, f.vestingAddr, outsider));
        await expectDecryptToFail(() => decrypt128(s.totalAllocation, f.vestingAddr, outsider));
        await expectDecryptToFail(() => decrypt128(s.releasable_, f.vestingAddr, outsider));
      }
    });

    it("攻击者不能用受益人的密文句柄转账（ERC7984 ACL 检查）", async function () {
      await time.increaseTo(f.start + DURATION + 1);
      await f.vesting.release(f.cTokenAddr);
      const aliceBal = await f.cToken.confidentialBalanceOf(f.alice.address);
      await expect(
        f.cToken.connect(f.bob)["confidentialTransfer(address,bytes32)"](f.bob.address, aliceBal),
      ).to.be.revertedWithCustomError(f.cToken, "ERC7984UnauthorizedUseOfEncryptedAmount");
    });
  });

  // ============ 4. 工厂与批量 ============
  describe("4. 工厂克隆 + 批量加密注资", function () {
    it("钱包地址可预测，参数正确初始化；链上 encodeInitArgs 与前端编码一致", async function () {
      const args = initArgs(f.alice.address, f.start, DURATION, 0, f.project.address, f.auditor.address);
      expect(
        await f.factory.encodeInitArgs(f.alice.address, f.start, DURATION, 0, f.project.address, f.auditor.address),
      ).to.equal(args);
      expect(await f.factory.predictVestingWalletConfidential(args)).to.equal(f.vestingAddr);
      expect(await f.vesting.owner()).to.equal(f.alice.address);
      expect(await f.vesting.start()).to.equal(BigInt(f.start));
      expect(await f.vesting.duration()).to.equal(BigInt(DURATION));
      expect(await f.vesting.revoker()).to.equal(f.project.address);
      expect(await f.vesting.auditor()).to.equal(f.auditor.address);
      expect(await f.vesting.factory()).to.equal(f.factoryAddr);
    });

    it("克隆不能被二次初始化", async function () {
      await expect(
        f.vesting.initialize(f.bob.address, f.start, DURATION, 0, f.bob.address, f.bob.address),
      ).to.be.revertedWithCustomError(f.vesting, "InvalidInitialization");
    });

    it("同一 initArgs 不能重复 create", async function () {
      const args = initArgs(f.alice.address, f.start, DURATION, 0, f.project.address, f.auditor.address);
      await expect(f.factory.createVestingWalletConfidential(args)).to.be.revertedWithCustomError(
        f.factory,
        "FailedDeployment",
      );
    });

    it("一批 3 个受益人、不同金额，到期后各自领到自己的数", async function () {
      const start = (await time.latest()) + START_DELAY;
      const amounts = [ethers.parseUnits("100", 6), ethers.parseUnits("250.5", 6), ethers.parseUnits("42", 6)];
      const people = [f.alice, f.carol, f.dave];
      const wallets = await f.createAndFund(
        people.map((p, i) => ({ beneficiary: p.address, amount: amounts[i], start, cliff: 0 })),
      );
      expect(wallets.length).to.equal(3);

      await time.increaseTo(start + DURATION + 1);
      for (let i = 0; i < 3; i++) {
        const w = await f.walletAt(wallets[i]);
        await w.release(f.cTokenAddr);
      }
      // carol / dave 只有这一笔；alice 还有 fixture 里那个钱包（未领取），所以只多出 100
      expect(await decrypt64(await f.cToken.confidentialBalanceOf(f.carol.address), f.cTokenAddr, f.carol)).to.equal(
        amounts[1],
      );
      expect(await decrypt64(await f.cToken.confidentialBalanceOf(f.dave.address), f.cTokenAddr, f.dave)).to.equal(
        amounts[2],
      );
      expect(await decrypt64(await f.cToken.confidentialBalanceOf(f.alice.address), f.cTokenAddr, f.alice)).to.equal(
        amounts[0],
      );
    });

    it("对已存在的钱包再次注资 = 追加额度", async function () {
      await f.createAndFund([{ beneficiary: f.alice.address, amount: ALLOCATION_CONF, start: f.start }]);
      await time.increaseTo(f.start + DURATION + 1);
      await f.vesting.release(f.cTokenAddr);
      const bal = await f.cToken.confidentialBalanceOf(f.alice.address);
      expect(await decrypt64(bal, f.cTokenAddr, f.alice)).to.equal(ALLOCATION_CONF * 2n);
    });

    it("未授权 operator 的地址不能用工厂花别人的钱 / 自己没授权也注资失败", async function () {
      const start = (await time.latest()) + START_DELAY;
      const enc = await fhevm.createEncryptedInput(f.factoryAddr, f.bob.address).add64(1n).encrypt();
      const plans = [
        { encryptedAmount: enc.handles[0], initArgs: initArgs(f.carol.address, start, DURATION, 0, f.bob.address) },
      ];
      await expect(
        f.factory.connect(f.bob).batchCreateAndFund(f.cTokenAddr, plans, enc.inputProof),
      ).to.be.revertedWithCustomError(f.cToken, "ERC7984UnauthorizedSpender");
    });

    it("非法 initArgs（受益人为 0 / cliff > duration）被拒绝", async function () {
      const start = (await time.latest()) + START_DELAY;
      await expect(
        f.factory.createVestingWalletConfidential(initArgs(ethers.ZeroAddress, start, DURATION, 0, f.project.address)),
      ).to.be.revertedWithCustomError(f.factory, "ShadowVestingInvalidInitArgs");
      await expect(
        f.factory.createVestingWalletConfidential(initArgs(f.alice.address, start, DURATION, DURATION + 1, f.project.address)),
      ).to.be.revertedWithCustomError(f.factory, "ShadowVestingInvalidInitArgs");
    });
  });

  // ============ 5. Cliff ============
  describe("5. Cliff", function () {
    it("cliff 前领 0，cliff 当刻按线性补齐 1/4", async function () {
      const start = (await time.latest()) + START_DELAY;
      const [addr] = await f.createAndFund([
        { beneficiary: f.carol.address, amount: ALLOCATION_CONF, start, cliff: DURATION / 4 },
      ]);
      const w = await f.walletAt(addr);
      expect(await w.cliff()).to.equal(BigInt(start + DURATION / 4));

      await time.setNextBlockTimestamp(start + DURATION / 4 - 1);
      await w.release(f.cTokenAddr);
      const h0 = await f.cToken.confidentialBalanceOf(f.carol.address);
      expect(await decrypt64(h0, f.cTokenAddr, f.carol)).to.equal(0n);

      await time.setNextBlockTimestamp(start + DURATION / 4);
      await w.release(f.cTokenAddr);
      const h1 = await f.cToken.confidentialBalanceOf(f.carol.address);
      expect(await decrypt64(h1, f.cTokenAddr, f.carol)).to.equal(ALLOCATION_CONF / 4n);
    });
  });

  // ============ 6. 撤销 ============
  describe("6. 撤销未解锁部分", function () {
    it("中点撤销：项目方收回 1/2 且可解密回收额；受益人最终只能领 1/2", async function () {
      await time.setNextBlockTimestamp(f.start + DURATION / 2);
      const tx = await f.vesting.connect(f.project).revoke(f.cTokenAddr);
      const returned = await revokedHandle(f.vesting, tx);
      expect(await decrypt64(returned, f.cTokenAddr, f.project)).to.equal(ALLOCATION_CONF / 2n);
      expect(await f.vesting.revokedAt()).to.equal(BigInt(f.start + DURATION / 2));

      // 撤销后立刻可领全部已解锁额；到期后也不会再多
      await f.vesting.release(f.cTokenAddr);
      await time.increaseTo(f.start + DURATION + 1);
      await f.vesting.release(f.cTokenAddr);
      const bal = await f.cToken.confidentialBalanceOf(f.alice.address);
      expect(await decrypt64(bal, f.cTokenAddr, f.alice)).to.equal(ALLOCATION_CONF / 2n);
    });

    it("先领 1/4，再在 1/2 撤销：回收 1/2，受益人总共 1/2", async function () {
      await time.setNextBlockTimestamp(f.start + DURATION / 4);
      await f.vesting.release(f.cTokenAddr);
      await time.setNextBlockTimestamp(f.start + DURATION / 2);
      const returned = await revokedHandle(f.vesting, await f.vesting.connect(f.project).revoke(f.cTokenAddr));
      expect(await decrypt64(returned, f.cTokenAddr, f.project)).to.equal(ALLOCATION_CONF / 2n);

      await f.vesting.release(f.cTokenAddr);
      const bal = await f.cToken.confidentialBalanceOf(f.alice.address);
      expect(await decrypt64(bal, f.cTokenAddr, f.alice)).to.equal(ALLOCATION_CONF / 2n);
    });

    it("开始前撤销：全部收回，项目方金库恢复", async function () {
      await f.vesting.connect(f.project).revoke(f.cTokenAddr);
      const treasury = await f.cToken.confidentialBalanceOf(f.project.address);
      expect(await decrypt64(treasury, f.cTokenAddr, f.project)).to.equal(TREASURY_CONF);
      await f.vesting.release(f.cTokenAddr);
      const bal = await f.cToken.confidentialBalanceOf(f.alice.address);
      expect(await decrypt64(bal, f.cTokenAddr, f.alice)).to.equal(0n);
    });

    it("撤销后快照：总额 = 可领取 = 撤销时已解锁额", async function () {
      await time.setNextBlockTimestamp(f.start + DURATION / 2);
      await f.vesting.connect(f.project).revoke(f.cTokenAddr);
      await f.vesting.connect(f.alice).snapshot(f.cTokenAddr);
      const s = await f.vesting.snapshotOf(f.cTokenAddr);
      expect(await decrypt128(s.totalAllocation, f.vestingAddr, f.alice)).to.equal(ALLOCATION_CONF / 2n);
      expect(await decrypt128(s.releasable_, f.vestingAddr, f.alice)).to.equal(ALLOCATION_CONF / 2n);
    });

    it("非 revoker 撤销被拒；受益人也不能自己撤销", async function () {
      for (const who of [f.bob, f.alice]) {
        await expect(f.vesting.connect(who).revoke(f.cTokenAddr))
          .to.be.revertedWithCustomError(f.vesting, "ShadowVestingUnauthorizedRevoker")
          .withArgs(who.address);
      }
    });

    it("不能重复撤销", async function () {
      await f.vesting.connect(f.project).revoke(f.cTokenAddr);
      await expect(f.vesting.connect(f.project).revoke(f.cTokenAddr)).to.be.revertedWithCustomError(
        f.vesting,
        "ShadowVestingAlreadyRevoked",
      );
    });

    it("revoker = 0 的钱包不可撤销", async function () {
      const start = (await time.latest()) + START_DELAY;
      const [addr] = await f.createAndFund([
        { beneficiary: f.carol.address, amount: ALLOCATION_CONF, start, revoker: ethers.ZeroAddress },
      ]);
      const w = await f.walletAt(addr);
      await expect(w.connect(f.project).revoke(f.cTokenAddr)).to.be.revertedWithCustomError(
        w,
        "ShadowVestingNotRevocable",
      );
    });

    it("受益人看不到回收额，攻击者也看不到", async function () {
      await time.setNextBlockTimestamp(f.start + DURATION / 2);
      const returned = await revokedHandle(f.vesting, await f.vesting.connect(f.project).revoke(f.cTokenAddr));
      await expectDecryptToFail(() => decrypt64(returned, f.cTokenAddr, f.alice));
      await expectDecryptToFail(() => decrypt64(returned, f.cTokenAddr, f.bob));
    });
  });

  // ============ 7. 审计员只读视图 ============
  describe("7. 审计员：只读，能看不能动", function () {
    it("审计员直接生成快照并解密总额 / 已解锁 / 可领取 / 已领取；项目方和攻击者看不到", async function () {
      await time.setNextBlockTimestamp(f.start + DURATION / 4);
      await f.vesting.release(f.cTokenAddr); // 先领 1/4
      await time.setNextBlockTimestamp(f.start + DURATION / 2);
      await f.vesting.connect(f.auditor).snapshot(f.cTokenAddr);

      const s = await f.vesting.snapshotOf(f.cTokenAddr);
      expect(await decrypt128(s.totalAllocation, f.vestingAddr, f.auditor)).to.equal(ALLOCATION_CONF);
      expect(await decrypt128(s.vested, f.vestingAddr, f.auditor)).to.equal(ALLOCATION_CONF / 2n);
      expect(await decrypt128(s.releasable_, f.vestingAddr, f.auditor)).to.equal(ALLOCATION_CONF / 4n);
      expect(await decrypt128(s.released_, f.vestingAddr, f.auditor)).to.equal(ALLOCATION_CONF / 4n);
      // 同一份快照受益人也能看
      expect(await decrypt128(s.released_, f.vestingAddr, f.alice)).to.equal(ALLOCATION_CONF / 4n);

      for (const outsider of [f.project, f.bob]) {
        await expectDecryptToFail(() => decrypt128(s.totalAllocation, f.vestingAddr, outsider));
        await expectDecryptToFail(() => decrypt128(s.released_, f.vestingAddr, outsider));
      }
    });

    it("开始前快照：未初始化的 vested / released 也会变成可解密的 0", async function () {
      await f.vesting.connect(f.auditor).snapshot(f.cTokenAddr);
      const s = await f.vesting.snapshotOf(f.cTokenAddr);
      expect(s.vested).to.not.equal(ethers.ZeroHash);
      expect(s.released_).to.not.equal(ethers.ZeroHash);
      expect(await decrypt128(s.vested, f.vestingAddr, f.auditor)).to.equal(0n);
      expect(await decrypt128(s.released_, f.vestingAddr, f.auditor)).to.equal(0n);
    });

    it("工厂批量审计快照：一笔交易覆盖 3 个钱包，金额各自正确", async function () {
      const start = (await time.latest()) + START_DELAY;
      const amounts = [ethers.parseUnits("10", 6), ethers.parseUnits("20.5", 6), ethers.parseUnits("30", 6)];
      const wallets = await f.createAndFund(
        [f.alice, f.carol, f.dave].map((p, i) => ({ beneficiary: p.address, amount: amounts[i], start })),
      );
      await time.increaseTo(start + DURATION + 1);
      await f.factory.connect(f.auditor).auditSnapshot(f.cTokenAddr, wallets);

      for (let i = 0; i < 3; i++) {
        const w = await f.walletAt(wallets[i]);
        const s = await w.snapshotOf(f.cTokenAddr);
        expect(await decrypt128(s.totalAllocation, wallets[i], f.auditor)).to.equal(amounts[i]);
        expect(await decrypt128(s.releasable_, wallets[i], f.auditor)).to.equal(amounts[i]);
      }
    });

    it("非审计员不能用工厂批量快照；也不能直接快照别人的钱包", async function () {
      await expect(f.factory.connect(f.bob).auditSnapshot(f.cTokenAddr, [f.vestingAddr]))
        .to.be.revertedWithCustomError(f.factory, "ShadowVestingNotAuditor")
        .withArgs(f.vestingAddr, f.bob.address);
      await expect(f.factory.connect(f.project).auditSnapshot(f.cTokenAddr, [f.vestingAddr]))
        .to.be.revertedWithCustomError(f.factory, "ShadowVestingNotAuditor");
    });

    it("没有设置审计员的钱包：任何非受益人都不能快照", async function () {
      const start = (await time.latest()) + START_DELAY;
      const [addr] = await f.createAndFund([
        { beneficiary: f.carol.address, amount: ALLOCATION_CONF, start, auditor: ethers.ZeroAddress },
      ]);
      const w = await f.walletAt(addr);
      expect(await w.auditor()).to.equal(ethers.ZeroAddress);
      await expect(w.connect(f.auditor).snapshot(f.cTokenAddr)).to.be.revertedWithCustomError(
        w,
        "ShadowVestingUnauthorizedViewer",
      );
      await expect(f.factory.connect(f.auditor).auditSnapshot(f.cTokenAddr, [addr])).to.be.revertedWithCustomError(
        f.factory,
        "ShadowVestingNotAuditor",
      );
    });

    it("审计员不能动钱：不能撤销，代调 release 钱也只进受益人", async function () {
      await expect(f.vesting.connect(f.auditor).revoke(f.cTokenAddr)).to.be.revertedWithCustomError(
        f.vesting,
        "ShadowVestingUnauthorizedRevoker",
      );
      await time.increaseTo(f.start + DURATION + 1);
      await f.vesting.connect(f.auditor).release(f.cTokenAddr);
      expect(await f.cToken.confidentialBalanceOf(f.auditor.address)).to.equal(ethers.ZeroHash);
      const bal = await f.cToken.confidentialBalanceOf(f.alice.address);
      expect(await decrypt64(bal, f.cTokenAddr, f.alice)).to.equal(ALLOCATION_CONF);
    });

    it("撤销后：审计员也能解密回收额，受益人不能", async function () {
      await time.setNextBlockTimestamp(f.start + DURATION / 2);
      const returned = await revokedHandle(f.vesting, await f.vesting.connect(f.project).revoke(f.cTokenAddr));
      expect(await decrypt64(returned, f.cTokenAddr, f.auditor)).to.equal(ALLOCATION_CONF / 2n);
      await expectDecryptToFail(() => decrypt64(returned, f.cTokenAddr, f.alice));
    });

    it("伪造钱包：工厂拒绝为非本工厂创建的地址代做快照", async function () {
      await expect(f.factory.connect(f.auditor).auditSnapshot(f.cTokenAddr, [f.cTokenAddr])).to.be.reverted;
    });
  });
});
