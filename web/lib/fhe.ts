"use client";

import { getAddress, type JsonRpcSigner } from "ethers";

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

export type Stage = (text: string) => void;

/** 给一个 promise 加超时，超时后抛出带阶段名的错误 */
function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = window.setTimeout(() => reject(new Error(`${what}超过 ${Math.round(ms / 1000)} 秒没有完成`)), ms);
    p.then(
      (v) => {
        window.clearTimeout(t);
        resolve(v);
      },
      (e) => {
        window.clearTimeout(t);
        reject(e);
      },
    );
  });
}

async function getSession(signer: JsonRpcSigner, contracts: string[], stage: Stage): Promise<Session> {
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
  stage("正在加载 FHE 引擎（首次需下载几 MB）…");
  const fhe = await withTimeout(getFhevm(), 90_000, "加载 FHE 引擎");
  const { publicKey, privateKey } = fhe.generateKeypair();
  const start = Math.floor(Date.now() / 1000);
  const eip712 = fhe.createEIP712(publicKey, contracts, start, DAYS);
  stage("请在 MetaMask 中签名解密授权（1 天内有效）。没看到弹窗的话，点一下浏览器右上角的 MetaMask 图标。");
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

/** 句柄第 30 字节是 FHE 类型 id（来自 relayer-sdk FhevmHandle），据此算位宽 */
const BITS: Record<number, number> = { 0: 2, 2: 8, 3: 16, 4: 32, 5: 64, 6: 128, 7: 160, 8: 256 };
function handleBits(h: string) {
  const id = parseInt(h.slice(2 + 60, 2 + 62), 16);
  return BITS[id] ?? 256;
}
export const MAX_DECRYPT_CONTRACTS = 10; // relayer-sdk: MAX_USER_DECRYPT_CONTRACT_ADDRESSES
const MAX_BITS = 2048; // relayer-sdk: check2048EncryptedBits

/**
 * 解密一组句柄。pairs 里每个句柄要配上"持有该句柄 ACL 的合约地址"
 * （余额句柄 -> 代币合约；快照 / released 句柄 -> vesting 钱包合约）。
 * - 未初始化句柄（全 0）直接视为 0
 * - 一次签名覆盖所有涉及的合约（最多 10 个），句柄按 2048 bit 自动分成多次请求
 */
export async function userDecrypt(
  signer: JsonRpcSigner,
  pairs: { handle: string; contractAddress: string }[],
  stage: Stage = () => {},
): Promise<bigint[]> {
  const live = pairs
    .filter((p) => p.handle !== ZERO_HANDLE)
    .map((p) => ({ handle: p.handle, contractAddress: getAddress(p.contractAddress) }));
  const result = new Map<string, bigint>();
  if (live.length) {
    // 统一成 EIP-55 校验和格式，去重
    const contracts = Array.from(new Set(live.map((p) => getAddress(p.contractAddress))));
    if (contracts.length > MAX_DECRYPT_CONTRACTS) {
      throw new Error(`一次最多解密 ${MAX_DECRYPT_CONTRACTS} 个合约的数据，这次涉及 ${contracts.length} 个`);
    }
    const s = await getSession(signer, contracts, stage);
    stage("正在加载 FHE 引擎…");
    const fhe = await withTimeout(getFhevm(), 90_000, "加载 FHE 引擎");
    const user = await signer.getAddress();

    // 按位宽切组
    const groups: { handle: string; contractAddress: string }[][] = [[]];
    let bits = 0;
    for (const p of live) {
      const b = handleBits(p.handle);
      if (bits + b > MAX_BITS) {
        groups.push([]);
        bits = 0;
      }
      groups[groups.length - 1].push(p);
      bits += b;
    }

    for (let i = 0; i < groups.length; i++) {
      stage(
        groups.length > 1
          ? `已签名，正在等 Zama relayer 解密（第 ${i + 1}/${groups.length} 组）…`
          : "已签名，正在等 Zama relayer 返回解密结果（刚上链的密文可能需要几十秒）…",
      );
      const t0 = performance.now();
      const out = await withTimeout(
        fhe.userDecrypt(groups[i], s.privateKey, s.publicKey, s.signature, s.contracts, user, s.start, s.days),
        180_000,
        "relayer 解密",
      );
      console.info(`[shadowvest] userDecrypt ${groups[i].length} handles in ${Math.round(performance.now() - t0)}ms`);
      for (const [h, v] of Object.entries(out)) result.set(h.toLowerCase(), BigInt(v as any));
    }
  }
  return pairs.map((p) => {
    if (p.handle === ZERO_HANDLE) return 0n;
    const v = result.get(p.handle.toLowerCase());
    if (v === undefined) throw new Error(`relayer 没有返回句柄 ${p.handle.slice(0, 10)}… 的解密结果`);
    return v;
  });
}
