"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { short, useWallet } from "@/lib/wallet";

const LINKS = [
  { href: "/", label: "公开账本" },
  { href: "/compare/", label: "为什么要保密" },
  { href: "/project/", label: "项目方" },
  { href: "/me/", label: "我的解锁" },
  { href: "/audit/", label: "审计" },
];

export function Topbar() {
  const path = usePathname();
  const { account, chainOk, hasWallet, connect, switchChain } = useWallet();

  return (
    <header className="topbar">
      <Link href="/" className="wordmark">
        <span className="wordmark-mark" aria-hidden />
        ShadowVest
      </Link>
      <nav className="nav" aria-label="主导航">
        {LINKS.map((l) => {
          const active = l.href === "/" ? path === "/" : path?.startsWith(l.href.replace(/\/$/, ""));
          return (
            <Link key={l.href} href={l.href} aria-current={active ? "page" : undefined}>
              {l.label}
            </Link>
          );
        })}
      </nav>
      {!hasWallet ? (
        <a className="btn ghost" href="https://metamask.io/download/" target="_blank" rel="noreferrer">
          安装 MetaMask
        </a>
      ) : !account ? (
        <button className="btn" onClick={() => connect()}>
          连接钱包
        </button>
      ) : !chainOk ? (
        <button className="btn unlock" onClick={() => switchChain()}>
          切换到 Sepolia
        </button>
      ) : (
        <span className="mono" title={account}>
          {short(account)}
        </span>
      )}
    </header>
  );
}
