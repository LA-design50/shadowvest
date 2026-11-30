"use client";

import { BrowserProvider, JsonRpcProvider, JsonRpcSigner } from "ethers";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import { CHAIN_ID, CHAIN_ID_HEX, RPC_URL } from "./config";

type Eip1193 = {
  request: (args: { method: string; params?: unknown[] | object }) => Promise<unknown>;
  on?: (event: string, cb: (...args: any[]) => void) => void;
  removeListener?: (event: string, cb: (...args: any[]) => void) => void;
};

declare global {
  interface Window {
    ethereum?: Eip1193;
  }
}

type WalletState = {
  account: string | null;
  chainOk: boolean;
  hasWallet: boolean;
  connect: () => Promise<void>;
  switchChain: () => Promise<void>;
  getSigner: () => Promise<JsonRpcSigner>;
};

const WalletCtx = createContext<WalletState | null>(null);

/** 只读 provider：列表、事件、句柄读取都走这里，不依赖钱包 */
export const readProvider = new JsonRpcProvider(RPC_URL, CHAIN_ID, { staticNetwork: true });

export function WalletProvider({ children }: { children: ReactNode }) {
  const [account, setAccount] = useState<string | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);
  const [hasWallet, setHasWallet] = useState(false);

  useEffect(() => {
    const eth = window.ethereum;
    if (!eth) return;
    setHasWallet(true);
    eth.request({ method: "eth_accounts" }).then((a) => setAccount((a as string[])[0] ?? null));
    eth.request({ method: "eth_chainId" }).then((c) => setChainId(parseInt(c as string, 16)));
    const onAccounts = (a: string[]) => setAccount(a[0] ?? null);
    const onChain = (c: string) => setChainId(parseInt(c, 16));
    eth.on?.("accountsChanged", onAccounts);
    eth.on?.("chainChanged", onChain);
    return () => {
      eth.removeListener?.("accountsChanged", onAccounts);
      eth.removeListener?.("chainChanged", onChain);
    };
  }, []);

  const connect = useCallback(async () => {
    if (!window.ethereum) throw new Error("没有检测到浏览器钱包，请安装 MetaMask");
    const a = (await window.ethereum.request({ method: "eth_requestAccounts" })) as string[];
    setAccount(a[0] ?? null);
  }, []);

  const switchChain = useCallback(async () => {
    if (!window.ethereum) return;
    await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN_ID_HEX }] });
  }, []);

  const getSigner = useCallback(async () => {
    if (!window.ethereum) throw new Error("没有检测到浏览器钱包，请安装 MetaMask");
    if (chainId !== CHAIN_ID) await switchChain();
    return new BrowserProvider(window.ethereum as any).getSigner();
  }, [chainId, switchChain]);

  const value = useMemo<WalletState>(
    () => ({ account, chainOk: chainId === CHAIN_ID, hasWallet, connect, switchChain, getSigner }),
    [account, chainId, hasWallet, connect, switchChain, getSigner],
  );
  return <WalletCtx.Provider value={value}>{children}</WalletCtx.Provider>;
}

export function useWallet() {
  const v = useContext(WalletCtx);
  if (!v) throw new Error("useWallet must be used inside WalletProvider");
  return v;
}

export const sameAddr = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
export const short = (a: string, n = 4) => `${a.slice(0, 2 + n)}…${a.slice(-n)}`;
