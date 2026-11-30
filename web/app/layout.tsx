import type { Metadata } from "next";
import type { ReactNode } from "react";

import { Topbar } from "@/components/Topbar";
import { WalletProvider } from "@/lib/wallet";

import "./globals.css";

export const metadata: Metadata = {
  title: "ShadowVest — 保密代币解锁",
  description: "基于 Zama FHE 与 ERC-7984 的保密 Vesting：时间表公开，金额只有受益人能解密。",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>
        <WalletProvider>
          <div className="shell">
            <Topbar />
            <main>{children}</main>
          </div>
        </WalletProvider>
      </body>
    </html>
  );
}
