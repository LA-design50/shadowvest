"use client";

import { AbiCoder, Contract, formatUnits, getAddress, parseUnits, type ContractRunner } from "ethers";

import { CONF_DECIMALS, FACTORY, TOKEN, UNDERLYING, WALLET_ABI } from "./config";
import { readProvider } from "./wallet";

export const factoryAt = (r: ContractRunner = readProvider) => new Contract(FACTORY.address, FACTORY.abi, r);
export const tokenAt = (r: ContractRunner = readProvider) => new Contract(TOKEN.address, TOKEN.abi, r);
export const underlyingAt = (r: ContractRunner = readProvider) => new Contract(UNDERLYING.address, UNDERLYING.abi, r);
export const walletAt = (addr: string, r: ContractRunner = readProvider) => new Contract(addr, WALLET_ABI, r);

export const fmt = (v: bigint) => {
  const s = formatUnits(v, CONF_DECIMALS);
  return s.endsWith(".0") ? s.slice(0, -2) : s;
};
export const parseConf = (s: string) => parseUnits(s.trim(), CONF_DECIMALS);

const coder = AbiCoder.defaultAbiCoder();
const INIT_TYPES = ["address", "uint48", "uint48", "uint48", "address", "address"];
export const ZERO_ADDR = "0x0000000000000000000000000000000000000000";

export function encodeInitArgs(
  beneficiary: string,
  start: number,
  duration: number,
  cliff: number,
  revoker: string,
  auditor: string = ZERO_ADDR,
) {
  return coder.encode(INIT_TYPES, [beneficiary, start, duration, cliff, revoker, auditor]);
}

export type VestingInfo = {
  wallet: string;
  beneficiary: string;
  start: number;
  duration: number;
  cliffSeconds: number;
  revoker: string; // 0x0 = 不可撤销
  auditor: string; // 0x0 = 无审计员
  createdBlock: number;
};

/** 从工厂的 VestingWalletConfidentialCreated 事件还原所有钱包（initArgs 是明文：地址和时间表公开，金额不公开） */
export async function listWallets(): Promise<VestingInfo[]> {
  const f = factoryAt();
  const latest = await readProvider.getBlockNumber();
  const from = Math.max(0, FACTORY.blockNumber || latest - 200_000);
  const step = 40_000; // 公共 RPC 常见的 getLogs 区间限制
  const out: VestingInfo[] = [];
  for (let b = from; b <= latest; b += step) {
    const logs = await f.queryFilter(f.filters.VestingWalletConfidentialCreated(), b, Math.min(latest, b + step - 1));
    for (const log of logs) {
      const { args } = log as any;
      const [beneficiary, start, duration, cliff, revoker, auditor] = coder.decode(INIT_TYPES, args.initArgs);
      out.push({
        wallet: getAddress(args.vestingWalletConfidential),
        beneficiary: getAddress(beneficiary),
        start: Number(start),
        duration: Number(duration),
        cliffSeconds: Number(cliff),
        revoker: getAddress(revoker),
        auditor: getAddress(auditor),
        createdBlock: log.blockNumber,
      });
    }
  }
  return out.reverse(); // 新的在前
}

export type WalletChainState = {
  owner: string;
  revoker: string;
  auditor: string;
  revokedAt: number;
  start: number;
  cliff: number;
  end: number;
  balanceHandle: string; // 代币合约里本钱包的保密余额句柄（公众可见，不可解密）
  releasedHandle: string;
};

export async function readWallet(addr: string): Promise<WalletChainState> {
  const w = walletAt(addr);
  const [owner, revoker, auditor, revokedAt, start, cliff, end, releasedHandle, balanceHandle] = await Promise.all([
    w.owner(),
    w.revoker(),
    w.auditor(),
    w.revokedAt(),
    w.start(),
    w.cliff(),
    w.end(),
    w.released(TOKEN.address),
    tokenAt().confidentialBalanceOf(addr),
  ]);
  return {
    owner: getAddress(owner),
    revoker: getAddress(revoker),
    auditor: getAddress(auditor),
    revokedAt: Number(revokedAt),
    start: Number(start),
    cliff: Number(cliff),
    end: Number(end),
    balanceHandle,
    releasedHandle,
  };
}

/** 纯时间进度（公开信息）：0..1 */
export function timeProgress(start: number, end: number, now: number, revokedAt = 0) {
  const t = revokedAt ? Math.min(now, revokedAt) : now;
  if (end <= start) return t >= end ? 1 : 0;
  return Math.min(1, Math.max(0, (t - start) / (end - start)));
}

export function fmtTime(ts: number) {
  return new Date(ts * 1000).toLocaleString("zh-CN", { hour12: false });
}

export function fmtDuration(sec: number) {
  if (sec < 60) return `${sec} 秒`;
  if (sec < 3600) return `${Math.round(sec / 60)} 分钟`;
  if (sec < 86400) return `${+(sec / 3600).toFixed(1)} 小时`;
  return `${+(sec / 86400).toFixed(1)} 天`;
}

/** 把交易错误翻译成可读的一句话 */
export function errMsg(e: unknown): string {
  const anyE = e as any;
  if (anyE?.code === "ACTION_REJECTED" || anyE?.info?.error?.code === 4001) return "你在钱包里取消了这次操作。";
  const reason = anyE?.revert?.name ?? anyE?.reason ?? anyE?.shortMessage ?? anyE?.message ?? String(e);
  return String(reason).slice(0, 220);
}

/** 解密快照（总额 / 已解锁 / 可领取 / 已领取）所需的四个句柄 */
export type SnapshotHandles = { total: string; vested: string; releasable: string; released: string; at: number };

export async function readSnapshot(addr: string, token: string): Promise<SnapshotHandles> {
  const s = await walletAt(addr).snapshotOf(token);
  return { total: s.totalAllocation, vested: s.vested, releasable: s.releasable_, released: s.released_, at: Number(s.timestamp) };
}
