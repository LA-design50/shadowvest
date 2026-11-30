"use client";

import type { JsonRpcSigner } from "ethers";

import { RELAYER_SDK_URL } from "./config";

/**
 * Zama relayer SDK 0.4.x（UMD，从 CDN 以 <script> 加载，挂在 window.relayerSDK）
 * 官方文档推荐 SSR 框架用 CDN bundle，避开 WASM / WebWorker 打包问题。
 *
 * 用到的 API（来自 relayer-sdk v0.4.5 源码）：
 *   initSDK()                                 加载 TFHE / TKMS wasm
 *   createInstance({...SepoliaConfig, network})
 *   instance.createEncryptedInput(contract, user).add64(v).encrypt() -> { handles: Uint8Array[], inputProof }
 *   instance.generateKeypair()                -> { publicKey, privateKey }（hex，无 0x）
 *   instance.createEIP712(pub, contracts, startTs:number, days:number)
 *   instance.userDecrypt(pairs, priv, pub, sigNo0x, contracts, user, startTs, days) -> Record<handle, bigint|bool|hex>
 *   单次 userDecrypt 的密文总位宽 ≤ 2048 bit
 */

type FhevmInstance = {
  createEncryptedInput: (contract: string, user: string) => {
    add64: (v: bigint | number) => unknown;
    encrypt: () => Promise<{ handles: Uint8Array[]; inputProof: Uint8Array }>;
  };
  generateKeypair: () => { publicKey: string; privateKey: string };
  createEIP712: (
    publicKey: string,
    contracts: string[],
    startTimestamp: number,
    durationDays: number,
  ) => { domain: any; types: Record<string, any[]>; message: any };
  userDecrypt: (
    pairs: { handle: string; contractAddress: string }[],
    privateKey: string,
    publicKey: string,
    signature: string,
    contracts: string[],
    user: string,
    startTimestamp: number,
    durationDays: number,
  ) => Promise<Record<string, bigint | boolean | string>>;
};

type RelayerSDK = {
  initSDK: () => Promise<boolean>;
  createInstance: (config: any) => Promise<FhevmInstance>;
  SepoliaConfig: Record<string, unknown>;
};

declare global {
  interface Window {
    relayerSDK?: RelayerSDK;
  }
}

export const ZERO_HANDLE = "0x" + "0".repeat(64);

let instancePromise: Promise<FhevmInstance> | null = null;

function loadScript(): Promise<RelayerSDK> {
  if (window.relayerSDK) return Promise.resolve(window.relayerSDK);
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[data-relayer-sdk]`);
    const s = existing ?? document.createElement("script");
    const done = () => (window.relayerSDK ? resolve(window.relayerSDK) : reject(new Error("relayer SDK 加载后未找到 window.relayerSDK")));
    s.addEventListener("load", done);
    s.addEventListener("error", () => reject(new Error(`无法加载 Zama relayer SDK：${RELAYER_SDK_URL}`)));
    if (!existing) {
      s.src = RELAYER_SDK_URL;
      s.async = true;
      s.dataset.relayerSdk = "1";
      document.head.appendChild(s);
    }
  });
}

/** 全站单例；第一次调用会下载 wasm（几 MB），之后复用 */
export function getFhevm(): Promise<FhevmInstance> {
  if (!instancePromise) {
    instancePromise = (async () => {
      const sdk = await loadScript();
      await sdk.initSDK();
      if (!window.ethereum) throw new Error("没有检测到浏览器钱包，请安装 MetaMask");
      return sdk.createInstance({ ...sdk.SepoliaConfig, network: window.ethereum });
    })().catch((e) => {
      instancePromise = null; // 允许重试
      throw e;
    });
  }
  return instancePromise;
}

const toHex = (u: Uint8Array) => "0x" + Array.from(u, (b) => b.toString(16).padStart(2, "0")).join("");

/** 加密一组 uint64 金额，目标合约 = contract（例如工厂），导入者 = user */
export async function encryptU64(contract: string, user: string, values: bigint[]) {
  const fhe = await getFhevm();
  const input = fhe.createEncryptedInput(contract, user);
  for (const v of values) input.add64(v);
  const { handles, inputProof } = await input.encrypt();
  return { handles: handles.map(toHex), inputProof: toHex(inputProof) };
}

// ---- 用户解密：一次签名，按合约集合缓存 1 天，避免每次解密都弹 MetaMask ----

type Session = { publicKey: string; privateKey: string; signature: string; start: number; days: number; contracts: string[] };
const DAYS = 1;

function sessionKey(user: string, contracts: string[]) {
  return `sv-decrypt:${user.toLowerCase()}:${contracts.map((c) => c.toLowerCase()).sort().join(",")}`;
}

async function getSession(signer: JsonRpcSigner, contracts: string[]): Promise<Session> {
  const user = await signer.getAddress();
  const key = sessionKey(user, contracts);
  try {
    const cached = sessionStorage.getItem(key);
    if (cached) {
      const s = JSON.parse(cached) as Session;
      if (s.start + s.days * 86400 > Date.now() / 1000 + 60) return s;
    }
  } catch {
    /* sessionStorage 不可用时每次重新签名 */
  }
  const fhe = await getFhevm();
  const { publicKey, privateKey } = fhe.generateKeypair();
  const start = Math.floor(Date.now() / 1000);
  const eip712 = fhe.createEIP712(publicKey, contracts, start, DAYS);
  const signature = await signer.signTypedData(
    eip712.domain,
    { UserDecryptRequestVerification: eip712.types.UserDecryptRequestVerification },
    eip712.message,
  );
  const s: Session = { publicKey, privateKey, signature: signature.replace(/^0x/, ""), start, days: DAYS, contracts };
  try {
    sessionStorage.setItem(key, JSON.stringify(s));
  } catch {
    /* ignore */
  }
  return s;
}

/**
 * 解密一组句柄。pairs 里每个句柄要配上"持有该句柄 ACL 的合约地址"
 * （余额句柄 -> 代币合约；快照 / released 句柄 -> vesting 钱包合约）。
 * 未初始化句柄（全 0）直接视为 0。
 */
export async function userDecrypt(
  signer: JsonRpcSigner,
  pairs: { handle: string; contractAddress: string }[],
): Promise<bigint[]> {
  const live = pairs.filter((p) => p.handle !== ZERO_HANDLE);
  const result = new Map<string, bigint>();
  if (live.length) {
    const contracts = Array.from(new Set(live.map((p) => p.contractAddress)));
    const s = await getSession(signer, contracts);
    const fhe = await getFhevm();
    const out = await fhe.userDecrypt(
      live,
      s.privateKey,
      s.publicKey,
      s.signature,
      s.contracts,
      await signer.getAddress(),
      s.start,
      s.days,
    );
    for (const [h, v] of Object.entries(out)) result.set(h.toLowerCase(), BigInt(v as any));
  }
  return pairs.map((p) => {
    if (p.handle === ZERO_HANDLE) return 0n;
    const v = result.get(p.handle.toLowerCase());
    if (v === undefined) throw new Error(`relayer 没有返回句柄 ${p.handle.slice(0, 10)}… 的解密结果`);
    return v;
  });
}
