"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { TOKEN } from "@/lib/config";
import { MAX_DECRYPT_CONTRACTS, userDecrypt } from "@/lib/fhe";
import { errMsg, factoryAt, fmt, fmtDuration, listWallets, readSnapshot, readWallet, type VestingInfo } from "@/lib/vesting";
import { sameAddr, short, useWallet } from "@/lib/wallet";

/** 一笔 auditSnapshot 交易覆盖的钱包数（与创建批次一致，留足 gas 余量） */
const SNAPSHOT_BATCH = 5;

type Figures = { total: bigint; vested: bigint; releasable: bigint; released: bigint; revoked: boolean };

export default function AuditPage() {
  const { account, getSigner } = useWallet();
  const [list, setList] = useState<VestingInfo[] | null>(null);
  const [figs, setFigs] = useState<Record<string, Figures>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    if (!account) return;
    setList(null);
    setFigs({});
    listWallets()
      .then((all) => setList(all.filter((w) => sameAddr(w.auditor, account))))
      .catch((e) => setMsg({ kind: "err", text: errMsg(e) }));
  }, [account]);

  async function auditAll() {
    if (!list?.length) return;
    setMsg(null);
    try {
      const signer = await getSigner();
      const factory = factoryAt(signer);
      const wallets = list.map((w) => w.wallet);
      // 解密按 10 个合约一组（一次签名），快照交易按 5 个一笔
      for (let i = 0; i < wallets.length; i += MAX_DECRYPT_CONTRACTS) {
        const group = wallets.slice(i, i + MAX_DECRYPT_CONTRACTS);
        for (let j = 0; j < group.length; j += SNAPSHOT_BATCH) {
          const part = group.slice(j, j + SNAPSHOT_BATCH);
          setBusy(`为第 ${i + j + 1}–${i + j + part.length} 个钱包生成审计快照，请在钱包中确认交易…`);
          await (await factory.auditSnapshot(TOKEN.address, part)).wait();
        }
        const [snaps, states] = await Promise.all([
          Promise.all(group.map((w) => readSnapshot(w, TOKEN.address))),
          Promise.all(group.map((w) => readWallet(w))),
        ]);
        const pairs = snaps.flatMap((s, k) =>
          [s.total, s.vested, s.releasable, s.released].map((handle) => ({ handle, contractAddress: group[k] })),
        );
        const values = await userDecrypt(signer, pairs, setBusy);
        setFigs((prev) => {
          const next = { ...prev };
          group.forEach((w, k) => {
            const [total, vested, releasable, released] = values.slice(k * 4, k * 4 + 4);
            next[w] = { total, vested, releasable, released, revoked: states[k].revokedAt > 0 };
          });
          return next;
        });
      }
      setMsg({ kind: "ok", text: `已解密 ${wallets.length} 个钱包。` });
    } catch (e) {
      setMsg({ kind: "err", text: errMsg(e) });
    } finally {
      setBusy(null);
    }
  }

  function exportCsv() {
    if (!list) return;
    const rows = [["wallet", "beneficiary", "total", "vested", "released", "claimable", "revoked"].join(",")];
    for (const w of list) {
      const f = figs[w.wallet];
      if (!f) continue;
      rows.push([w.wallet, w.beneficiary, fmt(f.total), fmt(f.vested), fmt(f.released), fmt(f.releasable), f.revoked].join(","));
    }
    const blob = new Blob([rows.join("\n")], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `shadowvest-audit-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  if (!account) {
    return (
      <>
        <h1>审计</h1>
        <p className="lede">用审计员地址连接钱包。项目方在创建解锁时可以指定一个审计员，审计员能核对每个钱包的额度，但不能动任何资金。</p>
      </>
    );
  }

  const decrypted = list?.filter((w) => figs[w.wallet]) ?? [];
  const sum = (k: keyof Omit<Figures, "revoked">) => decrypted.reduce((s, w) => s + figs[w.wallet][k], 0n);

  return (
    <>
      <h1>审计</h1>
      <p className="lede">
        指定 <span className="mono">{short(account)}</span> 为审计员的解锁钱包。公众看到的仍然是密文；
        只有你和各自的受益人能解密下面的数字。
      </p>

      {list === null && !msg && <p className="hint">读取中…</p>}
      {list && list.length === 0 && (
        <div className="panel empty">没有钱包指定这个地址为审计员。项目方在"项目方"页面创建时，可以填入审计员地址。</div>
      )}

      {list && list.length > 0 && (
        <>
          <div className="row" style={{ marginBottom: 16 }}>
            <button className="btn" disabled={!!busy} onClick={auditAll}>
              {decrypted.length ? "重新生成快照并解密" : `生成快照并解密全部 ${list.length} 个钱包`}
            </button>
            {decrypted.length > 0 && (
              <button className="btn ghost" disabled={!!busy} onClick={exportCsv}>
                导出 CSV
              </button>
            )}
            <span className="hint">
              每 {SNAPSHOT_BATCH} 个钱包一笔交易，每 {MAX_DECRYPT_CONTRACTS} 个钱包签一次名。
            </span>
          </div>

          <table className="ledger">
            <thead>
              <tr>
                <th>钱包</th>
                <th>受益人</th>
                <th className="hide-sm">时长</th>
                <th style={{ textAlign: "right" }}>分配总额</th>
                <th style={{ textAlign: "right" }}>已领取</th>
                <th style={{ textAlign: "right" }} className="hide-sm">
                  待领取
                </th>
              </tr>
            </thead>
            <tbody>
              {list.map((w) => {
                const f = figs[w.wallet];
                const cell = (v?: bigint) =>
                  v === undefined ? <span className="cipher">已加密</span> : <span className="figure">{fmt(v)}</span>;
                return (
                  <tr key={w.wallet}>
                    <td>
                      <Link className="mono" href={`/wallet/?a=${w.wallet}`}>
                        {short(w.wallet)}
                      </Link>{" "}
                      {f?.revoked ? <span className="tag revoked">已撤销</span> : null}
                    </td>
                    <td className="mono">{short(w.beneficiary)}</td>
                    <td className="hide-sm">{fmtDuration(w.duration)}</td>
                    <td style={{ textAlign: "right" }}>{cell(f?.total)}</td>
                    <td style={{ textAlign: "right" }}>{cell(f?.released)}</td>
                    <td style={{ textAlign: "right" }} className="hide-sm">
                      {cell(f?.releasable)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            {decrypted.length > 0 && (
              <tfoot>
                <tr>
                  <td colSpan={2}>合计（已解密 {decrypted.length}/{list.length}）</td>
                  <td className="hide-sm" />
                  <td style={{ textAlign: "right" }} className="figure">
                    {fmt(sum("total"))}
                  </td>
                  <td style={{ textAlign: "right" }} className="figure">
                    {fmt(sum("released"))}
                  </td>
                  <td style={{ textAlign: "right" }} className="figure hide-sm">
                    {fmt(sum("releasable"))}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </>
      )}

      {busy && <p className="status">{busy}</p>}
      {msg && <p className={`status ${msg.kind}`}>{msg.text}</p>}
    </>
  );
}
