"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { Cipher } from "@/components/Cipher";
import { Track } from "@/components/Track";
import { TOKEN } from "@/lib/config";
import { userDecrypt } from "@/lib/fhe";
import { errMsg, fmt, fmtDuration, listWallets, tokenAt, type VestingInfo } from "@/lib/vesting";
import { sameAddr, short, useWallet } from "@/lib/wallet";

export default function MePage() {
  const { account, getSigner } = useWallet();
  const [list, setList] = useState<VestingInfo[] | null>(null);
  const [bal, setBal] = useState<{ handle: string; value?: string } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!account) return;
    setList(null);
    Promise.all([listWallets(), tokenAt().confidentialBalanceOf(account)])
      .then(([all, h]) => {
        setList(all.filter((w) => sameAddr(w.beneficiary, account)));
        setBal({ handle: h });
      })
      .catch((e) => setMsg(errMsg(e)));
  }, [account]);

  async function reveal() {
    setMsg(null);
    setBusy(true);
    try {
      const signer = await getSigner();
      const [v] = await userDecrypt(signer, [{ handle: bal!.handle, contractAddress: TOKEN.address }]);
      setBal({ handle: bal!.handle, value: fmt(v) });
    } catch (e) {
      setMsg(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  if (!account) {
    return (
      <>
        <h1>我的解锁</h1>
        <p className="lede">用受益人地址连接钱包，查看分给你的解锁计划。</p>
      </>
    );
  }

  return (
    <>
      <h1>我的解锁</h1>
      <p className="lede">
        分给 <span className="mono">{short(account)}</span> 的解锁钱包。点进去签名，才能看到具体额度并领取。
      </p>

      {bal && (
        <div className="panel row" style={{ marginBottom: 24 }}>
          <span>cDEMO 余额</span>
          <Cipher handle={bal.handle} value={bal.value} />
          {!bal.value && (
            <button className="btn ghost" disabled={busy} onClick={reveal}>
              解密查看
            </button>
          )}
        </div>
      )}

      {list === null && !msg && <p className="hint">读取中…</p>}
      {list && list.length === 0 && <div className="panel empty">这个地址还没有收到任何解锁计划。</div>}
      {list && list.length > 0 && (
        <div style={{ display: "grid", gap: 16 }}>
          {list.map((w) => (
            <Link key={w.wallet} href={`/wallet/?a=${w.wallet}`} className="panel" style={{ textDecoration: "none" }}>
              <div className="row" style={{ justifyContent: "space-between", marginBottom: 12 }}>
                <span className="mono">{short(w.wallet, 6)}</span>
                <span className="hint">
                  {fmtDuration(w.duration)}
                  {w.cliffSeconds ? `，cliff ${fmtDuration(w.cliffSeconds)}` : ""}
                </span>
              </div>
              <Track start={w.start} cliff={w.start + w.cliffSeconds} end={w.start + w.duration} />
            </Link>
          ))}
        </div>
      )}
      {msg && <p className="status err">{msg}</p>}
    </>
  );
}
