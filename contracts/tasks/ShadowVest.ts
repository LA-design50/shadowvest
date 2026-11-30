import { FhevmType } from "@fhevm/hardhat-plugin";
import { task } from "hardhat/config";
import type { TaskArguments } from "hardhat/types";

/**
 * Sepolia / localhost 端到端演示（全部使用 hardhat-deploy 记录的地址）
 *
 *   1) npx hardhat --network sepolia vest:setup --amount 10000
 *        faucet 领 DEMO -> 包装成 cDEMO -> 授权工厂为 operator（7 天）
 *   2) npx hardhat --network sepolia vest:create --beneficiaries 0xA,0xB --amounts 100,250.5 \
 *        [--delay 120] [--duration 600] [--cliff 0] [--revocable true]
 *        加密金额 -> batchCreateAndFund，打印钱包地址
 *   3) 受益人账户执行（--signer 指定 getSigners() 下标）：
 *      npx hardhat --network sepolia vest:status  --wallet 0x... [--signer 1]   快照 + 解密
 *      npx hardhat --network sepolia vest:release --wallet 0x... [--signer 1]   领取 + 解密余额
 *   4) 项目方：npx hardhat --network sepolia vest:revoke --wallet 0x...
 *   5) 审计员（创建时 --auditor 指定）：
 *      npx hardhat --network sepolia vest:audit --wallets 0xW1,0xW2 [--signer 2]
 */

const DECIMALS = 6;

task("vest:setup", "Faucet DEMO, wrap into cDEMO, set factory as operator")
  .addOptionalParam("amount", "DEMO to wrap (human units)", "10000")
  .setAction(async (args: TaskArguments, hre) => {
    const { ethers, deployments, fhevm } = hre;
    await fhevm.initializeCLIApi();
    const [signer] = await ethers.getSigners();
    const underlying = await ethers.getContractAt("MockERC20", (await deployments.get("MockERC20")).address);
    const cTokenAddr = (await deployments.get("ConfidentialWrappedToken")).address;
    const cToken = await ethers.getContractAt("ConfidentialWrappedToken", cTokenAddr);
    const factoryAddr = (await deployments.get("ShadowVestingFactory")).address;

    const amount = ethers.parseUnits(args.amount, 18);
    await (await underlying.connect(signer).mint(signer.address, amount)).wait();
    await (await underlying.connect(signer).approve(cTokenAddr, amount)).wait();
    await (await cToken.connect(signer).wrap(signer.address, amount)).wait();
    const until = Math.floor(Date.now() / 1000) + 7 * 24 * 3600;
    await (await cToken.connect(signer).setOperator(factoryAddr, until)).wait();

    const h = await cToken.confidentialBalanceOf(signer.address);
    const bal = await fhevm.userDecryptEuint(FhevmType.euint64, h, cTokenAddr, signer);
    console.log(`cDEMO balance of ${signer.address}: ${ethers.formatUnits(bal, DECIMALS)}`);
  });

task("vest:create", "Batch create + fund confidential vesting wallets")
  .addParam("beneficiaries", "Comma-separated addresses")
  .addParam("amounts", "Comma-separated cDEMO amounts (human units, max 6 decimals)")
  .addOptionalParam("delay", "Seconds until start", "120")
  .addOptionalParam("duration", "Vesting duration seconds", "600")
  .addOptionalParam("cliff", "Cliff seconds", "0")
  .addOptionalParam("revocable", "true/false", "true")
  .addOptionalParam("auditor", "Auditor address (read-only viewer), default none", "")
  .setAction(async (args: TaskArguments, hre) => {
    const { ethers, deployments, fhevm } = hre;
    await fhevm.initializeCLIApi();
    const [signer] = await ethers.getSigners();
    const cTokenAddr = (await deployments.get("ConfidentialWrappedToken")).address;
    const factoryAddr = (await deployments.get("ShadowVestingFactory")).address;
    const factory = await ethers.getContractAt("ShadowVestingFactory", factoryAddr);

    const people: string[] = args.beneficiaries.split(",").map((s: string) => s.trim());
    const amounts = args.amounts.split(",").map((s: string) => ethers.parseUnits(s.trim(), DECIMALS));
    if (people.length !== amounts.length) throw new Error("beneficiaries / amounts length mismatch");

    const block = await ethers.provider.getBlock("latest");
    const start = block!.timestamp + parseInt(args.delay);
    const revoker = args.revocable === "true" ? signer.address : ethers.ZeroAddress;
    const auditor = args.auditor ? ethers.getAddress(args.auditor) : ethers.ZeroAddress;

    const input = fhevm.createEncryptedInput(factoryAddr, signer.address);
    for (const a of amounts) input.add64(a);
    const enc = await input.encrypt();

    const plans = [];
    for (let i = 0; i < people.length; i++) {
      const initArgs = await factory.encodeInitArgs(
        people[i], start, parseInt(args.duration), parseInt(args.cliff), revoker, auditor,
      );
      plans.push({ encryptedAmount: enc.handles[i], initArgs });
    }

    const tx = await factory.connect(signer).batchCreateAndFund(cTokenAddr, plans, enc.inputProof);
    console.log(`tx ${tx.hash} ...`);
    const receipt = await tx.wait();
    console.log(`status=${receipt?.status} gasUsed=${receipt?.gasUsed}`);
    for (let i = 0; i < plans.length; i++) {
      const w = await factory.predictVestingWalletConfidential(plans[i].initArgs);
      console.log(`wallet[${i}] ${w}  beneficiary=${people[i]}  start=${start}`);
    }
  });

task("vest:status", "Beneficiary: snapshot + decrypt total / vested / releasable")
  .addParam("wallet", "Vesting wallet address")
  .addOptionalParam("signer", "Signer index (beneficiary)", "0")
  .setAction(async (args: TaskArguments, hre) => {
    const { ethers, deployments, fhevm } = hre;
    await fhevm.initializeCLIApi();
    const signer = (await ethers.getSigners())[parseInt(args.signer)];
    const cTokenAddr = (await deployments.get("ConfidentialWrappedToken")).address;
    const w = await ethers.getContractAt("ShadowVestingWallet", args.wallet);

    await (await w.connect(signer).snapshot(cTokenAddr)).wait();
    const s = await w.snapshotOf(cTokenAddr);
    const dec = (h: string) => fhevm.userDecryptEuint(FhevmType.euint128, h, args.wallet, signer);
    console.log(`start=${await w.start()} cliff=${await w.cliff()} end=${await w.end()} revokedAt=${await w.revokedAt()}`);
    console.log(`total      ${ethers.formatUnits(await dec(s.totalAllocation), DECIMALS)}`);
    console.log(`vested     ${ethers.formatUnits(await dec(s.vested), DECIMALS)}`);
    console.log(`releasable ${ethers.formatUnits(await dec(s.releasable_), DECIMALS)}`);
    console.log(`released   ${ethers.formatUnits(await dec(s.released_), DECIMALS)}`);
  });

task("vest:release", "Release vested tokens to the beneficiary and decrypt balance")
  .addParam("wallet", "Vesting wallet address")
  .addOptionalParam("signer", "Signer index (beneficiary)", "0")
  .setAction(async (args: TaskArguments, hre) => {
    const { ethers, deployments, fhevm } = hre;
    await fhevm.initializeCLIApi();
    const signer = (await ethers.getSigners())[parseInt(args.signer)];
    const cTokenAddr = (await deployments.get("ConfidentialWrappedToken")).address;
    const cToken = await ethers.getContractAt("ConfidentialWrappedToken", cTokenAddr);
    const w = await ethers.getContractAt("ShadowVestingWallet", args.wallet);

    await (await w.connect(signer).release(cTokenAddr)).wait();
    const owner = await w.owner();
    const h = await cToken.confidentialBalanceOf(owner);
    if (owner.toLowerCase() === signer.address.toLowerCase()) {
      const bal = await fhevm.userDecryptEuint(FhevmType.euint64, h, cTokenAddr, signer);
      console.log(`beneficiary cDEMO balance: ${ethers.formatUnits(bal, DECIMALS)}`);
    } else {
      console.log(`released to ${owner}; balance handle ${h} (only beneficiary can decrypt)`);
    }
  });

task("vest:revoke", "Revoker: claw back unvested tokens and decrypt returned amount")
  .addParam("wallet", "Vesting wallet address")
  .setAction(async (args: TaskArguments, hre) => {
    const { ethers, deployments, fhevm } = hre;
    await fhevm.initializeCLIApi();
    const [signer] = await ethers.getSigners();
    const cTokenAddr = (await deployments.get("ConfidentialWrappedToken")).address;
    const w = await ethers.getContractAt("ShadowVestingWallet", args.wallet);

    const receipt = await (await w.connect(signer).revoke(cTokenAddr)).wait();
    for (const log of receipt!.logs) {
      const parsed = w.interface.parseLog(log);
      if (parsed?.name === "VestingRevoked") {
        const amt = await fhevm.userDecryptEuint(FhevmType.euint64, parsed.args.returnedAmount, cTokenAddr, signer);
        console.log(`returned to revoker: ${ethers.formatUnits(amt, DECIMALS)} cDEMO`);
      }
    }
  });

task("vest:audit", "Auditor: batch snapshot via factory, then decrypt every wallet")
  .addParam("wallets", "Comma-separated vesting wallet addresses")
  .addOptionalParam("signer", "Signer index (auditor)", "0")
  .setAction(async (args: TaskArguments, hre) => {
    const { ethers, deployments, fhevm } = hre;
    await fhevm.initializeCLIApi();
    const signer = (await ethers.getSigners())[parseInt(args.signer)];
    const cTokenAddr = (await deployments.get("ConfidentialWrappedToken")).address;
    const factory = await ethers.getContractAt("ShadowVestingFactory", (await deployments.get("ShadowVestingFactory")).address);
    const wallets: string[] = args.wallets.split(",").map((s: string) => ethers.getAddress(s.trim()));

    const tx = await factory.connect(signer).auditSnapshot(cTokenAddr, wallets);
    const receipt = await tx.wait();
    console.log(`auditSnapshot ${wallets.length} wallets, gasUsed=${receipt?.gasUsed}`);

    let sum = 0n;
    for (const addr of wallets) {
      const w = await ethers.getContractAt("ShadowVestingWallet", addr);
      const s = await w.snapshotOf(cTokenAddr);
      const dec = (h: string) => fhevm.userDecryptEuint(FhevmType.euint128, h, addr, signer);
      const [total, vested, releasable, released] = [
        await dec(s.totalAllocation), await dec(s.vested), await dec(s.releasable_), await dec(s.released_),
      ];
      sum += total;
      const f = (v: bigint) => ethers.formatUnits(v, DECIMALS).padStart(12);
      console.log(`${addr}  owner=${await w.owner()}  total${f(total)}  vested${f(vested)}  claimable${f(releasable)}  released${f(released)}`);
    }
    console.log(`sum of allocations: ${ethers.formatUnits(sum, DECIMALS)} cDEMO`);
  });
