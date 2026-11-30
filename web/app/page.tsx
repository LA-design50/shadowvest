"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { Cipher } from "@/components/Cipher";
import { Track } from "@/components/Track";
import { short } from "@/lib/wallet";
import { errMsg, fmtDuration, listWallets, readWallet, type VestingInfo } from "@/lib/vesting";

type Row = VestingInfo & { balanceHandle?: string; revokedAt?: number };

export default function LedgerPage() {
  const router = useRouter();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const list = await listWallets();
        if (!alive) return;
        setRows(list);
        // 逐个补上链上状态（余额句柄、撤销时间），列表先出来，句柄随后填充
        const top = list.slice(0, 40);
        const states = await Promise.all(top.map((w) => readWallet(w.wallet).catch(() => null)));
        if (!alive) return;
        setRows(list.map((w, i) => (states[i] ? { ...w, balanceHandle: states[i]!.balanceHandle, revokedAt: states[i]!.revokedAt } : w)));
      } catch (e) {
        if (alive) setError(errMsg(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  return (
    <>
      <h1>每一笔解锁都在链上，金额只有受益人看得见。</h1>
      <p className="lede">
        这是任何人打开区块浏览器都能看到的样子：谁在解锁、从哪天到哪天，全部公开可验证；
        但每个钱包里锁了多少，只是一串 FHE 密文。点开任意一行，用受益人身份签名，密文才会变成数字。
        想知道普通锁仓会泄露什么，看<a href="/compare/">对比</a>。
      </p>

      {error && <p className="status err">读取链上记录失败：{error}</p>}

      {!rows && !error && <p className="hint">正在从 Sepolia 读取工厂合约的创建记录…</p>}

      {rows && rows.length === 0 && (
        <div className="panel empty">
          还没有任何解锁钱包。去<a href="/project/">项目方页面</a>导入一份分配名单，创建第一批。
        </div>
      )}

      {rows && rows.length > 0 && (
        <table className="ledger">
          <thead>
            <tr>
              <th>钱包</th>
              <th>受益人</th>
              <th className="hide-sm">时长 / cliff</th>
              <th style={{ width: "26%" }}>按时间的解锁进度</th>
              <th>锁仓金额（链上原样）</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.wallet} onClick={() => router.push(`/wallet/?a=${r.wallet}`)}>
                <td>
                  <a className="mono" href={`/wallet/?a=${r.wallet}`} onClick={(e) => e.stopPropagation()}>
                    {short(r.wallet)}
                  </a>{" "}
                  {r.revokedAt ? <span className="tag revoked">已撤销</span> : null}
                </td>
                <td className="mono">{short(r.beneficiary)}</td>
                <td className="hide-sm">
                  {fmtDuration(r.duration)}
                  {r.cliffSeconds ? ` / ${fmtDuration(r.cliffSeconds)}` : ""}
                </td>
                <td>
                  <Track
                    start={r.start}
                    cliff={r.start + r.cliffSeconds}
                    end={r.start + r.duration}
                    revokedAt={r.revokedAt}
                    legend={false}
                  />
                </td>
                <td>{r.balanceHandle ? <Cipher handle={r.balanceHandle} /> : <span className="hint">读取中…</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
