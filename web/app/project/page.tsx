"use client";

import { formatUnits, getAddress, isAddress, parseUnits } from "ethers";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";

import { Cipher } from "@/components/Cipher";
import { BATCH_SIZE, CONF_DECIMALS, EXPLORER, FACTORY, TOKEN, UNDERLYING_DECIMALS } from "@/lib/config";
import { encryptU64, userDecrypt } from "@/lib/fhe";
import {
  encodeInitArgs,
  errMsg,
  factoryAt,
  fmt,
  fmtDuration,
  listWallets,
  tokenAt,
  underlyingAt,
  type VestingInfo,
} from "@/lib/vesting";
import { sameAddr, short, useWallet } from "@/lib/wallet";

type Plan = { beneficiary: string; amount: bigint };
type BatchStatus = { index: number; size: number; state: "waiting" | "encrypting" | "signing" | "mining" | "done" | "failed"; tx?: string; error?: string };

const SAMPLE = `address,amount
0x02325fc203591545781051Fc8842aa2d0b4976B2,1200
0x32a31C29a0cfE1DF605df9EFA7Dcaf16A7a7c180,800.5`;

/** 解析 "地址,金额" 每行一条；忽略表头与空行；同一地址合并 */
function parseCsv(text: string): { plans: Plan[]; errors: string[]; merged: number } {
  const errors: string[] = [];
  const map = new Map<string, bigint>();
  let merged = 0;
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .forEach((line, i) => {
      const [a, amt] = line.split(/[,\t;]/).map((s) => s?.trim());
      if (i === 0 && !isAddress(a)) return; // 表头
      if (!isAddress(a)) return errors.push(`第 ${i + 1} 行：地址格式不对（${a}）`);
      let v: bigint;
      try {
        v = parseUnits(amt ?? "", CONF_DECIMALS);
      } catch {
        return errors.push(`第 ${i + 1} 行：金额必须是数字，最多 6 位小数（${amt}）`);
      }
      if (v <= 0n) return errors.push(`第 ${i + 1} 行：金额必须大于 0`);
      const key = getAddress(a);
      if (map.has(key)) merged++;
      map.set(key, (map.get(key) ?? 0n) + v);
    });
  return { plans: Array.from(map, ([beneficiary, amount]) => ({ beneficiary, amount })), errors, merged };
}

export default function ProjectPage() {
  const { account, getSigner } = useWallet();

  // 资金
  const [demo, setDemo] = useState<bigint | null>(null);
  const [cBal, setCBal] = useState<{ handle: string; value?: string } | null>(null);
  const [isOp, setIsOp] = useState<boolean | null>(null);
  const [fundAmount, setFundAmount] = useState("10000");

  // 名单与时间表
  const [csv, setCsv] = useState(SAMPLE);
  const [delayMin, setDelayMin] = useState("2");
  const [durationMin, setDurationMin] = useState("10");
  const [cliffMin, setCliffMin] = useState("0");
  const [revocable, setRevocable] = useState(true);
  const [auditor, setAuditor] = useState("");
  const [batches, setBatches] = useState<BatchStatus[]>([]);

  const [mine, setMine] = useState<VestingInfo[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const parsed = useMemo(() => parseCsv(csv), [csv]);
  const total = parsed.plans.reduce((s, p) => s + p.amount, 0n);
  const nBatches = Math.ceil(parsed.plans.length / BATCH_SIZE);

  const refresh = useCallback(async () => {
    if (!account) return;
    const [d, h, op, list] = await Promise.all([
      underlyingAt().balanceOf(account),
      tokenAt().confidentialBalanceOf(account),
      tokenAt().isOperator(account, FACTORY.address),
      listWallets(),
    ]);
    setDemo(d);
    setCBal((prev) => (prev?.handle === h ? prev : { handle: h }));
    setIsOp(op);
    setMine(list.filter((w) => sameAddr(w.revoker, account)));
  }, [account]);

  useEffect(() => {
    refresh().catch((e) => setMsg({ kind: "err", text: errMsg(e) }));
  }, [refresh]);

  async function run(label: string, fn: () => Promise<void>) {
    setMsg(null);
    setBusy(label);
    try {
      await fn();
    } catch (e) {
      setMsg({ kind: "err", text: errMsg(e) });
    } finally {
      setBusy(null);
    }
  }

  const fund = () =>
    run("正在领取测试币并包装，钱包会依次弹出 3 笔交易…", async () => {
      const signer = await getSigner();
      const me = await signer.getAddress();
      const amt = parseUnits(fundAmount, UNDERLYING_DECIMALS);
      await (await underlyingAt(signer).mint(me, amt)).wait();
      await (await underlyingAt(signer).approve(TOKEN.address, amt)).wait();
      await (await tokenAt(signer).wrap(me, amt)).wait();
      await refresh();
      setMsg({ kind: "ok", text: `已把 ${fundAmount} DEMO 包装成 cDEMO。` });
    });

  const decryptBalance = () =>
    run("正在解密你的 cDEMO 余额…", async () => {
      const signer = await getSigner();
      const h = await tokenAt().confidentialBalanceOf(await signer.getAddress());
      const [v] = await userDecrypt(signer, [{ handle: h, contractAddress: TOKEN.address }], setBusy);
      setCBal({ handle: h, value: fmt(v) });
    });

  const approveFactory = () =>
    run("正在授权工厂合约代你转出 cDEMO…", async () => {
      const signer = await getSigner();
      const until = Math.floor(Date.now() / 1000) + 7 * 86400;
      await (await tokenAt(signer).setOperator(FACTORY.address, until)).wait();
      await refresh();
      setMsg({ kind: "ok", text: "已授权，7 天内有效。" });
    });

  const create = () =>
    run("正在创建…", async () => {
      const signer = await getSigner();
      const me = await signer.getAddress();
      const factory = factoryAt(signer);
      const block = await signer.provider.getBlock("latest");
      // 整份名单共用同一个时间表：开始时间只算一次
      const start = (block?.timestamp ?? Math.floor(Date.now() / 1000)) + Math.round(+delayMin * 60);
      const duration = Math.round(+durationMin * 60);
      const cliff = Math.round(+cliffMin * 60);
      if (cliff > duration) throw new Error("cliff 不能长于总时长");
      const revoker = revocable ? me : "0x0000000000000000000000000000000000000000";
      const auditorAddr = auditor.trim() ? getAddress(auditor.trim()) : "0x0000000000000000000000000000000000000000";

      const chunks: Plan[][] = [];
      for (let i = 0; i < parsed.plans.length; i += BATCH_SIZE) chunks.push(parsed.plans.slice(i, i + BATCH_SIZE));
      const st: BatchStatus[] = chunks.map((c, i) => ({ index: i, size: c.length, state: "waiting" }));
      setBatches([...st]);
      const update = (i: number, patch: Partial<BatchStatus>) => {
        st[i] = { ...st[i], ...patch };
        setBatches([...st]);
      };

      for (let i = 0; i < chunks.length; i++) {
        try {
          update(i, { state: "encrypting" });
          setBusy(`第 ${i + 1}/${chunks.length} 批：在浏览器里加密金额…`);
          const enc = await encryptU64(FACTORY.address, me, chunks[i].map((p) => p.amount));
          const plans = chunks[i].map((p, k) => ({
            encryptedAmount: enc.handles[k],
            initArgs: encodeInitArgs(p.beneficiary, start, duration, cliff, revoker, auditorAddr),
          }));
          update(i, { state: "signing" });
          setBusy(`第 ${i + 1}/${chunks.length} 批：请在钱包中确认交易…`);
          const tx = await factory.batchCreateAndFund(TOKEN.address, plans, enc.inputProof);
          update(i, { state: "mining", tx: tx.hash });
          await tx.wait();
          update(i, { state: "done" });
        } catch (e) {
          update(i, { state: "failed", error: errMsg(e) });
          throw e;
        }
      }
      await refresh();
      setMsg({ kind: "ok", text: `已创建 ${parsed.plans.length} 个保密解锁钱包。` });
    });

  const onFile = async (f: File | undefined) => {
    if (f) setCsv(await f.text());
  };

  if (!account) {
    return (
      <>
        <h1>发放一批保密解锁</h1>
        <p className="lede">连接项目方钱包后开始。演示用的 DEMO 代币可以免费领取。</p>
      </>
    );
  }

  const funded = cBal && cBal.handle !== "0x" + "0".repeat(64);

  return (
    <>
      <h1>发放一批保密解锁</h1>
      <p className="lede">
        名单和时间表上链后是公开的，金额在你的浏览器里加密，链上只留密文。创建完成后，连你自己也看不到每个钱包还剩多少。
      </p>

      <ol className="steps">
        <li className={funded ? "done" : ""}>
          <div className="panel">
            <h2>准备 cDEMO</h2>
            <p className="hint">
              领取测试用的 DEMO（18 位小数），包装成保密代币 cDEMO（6 位小数，1:1）。明文余额 {demo === null ? "…" : formatUnits(demo, 18)} DEMO。
            </p>
            <div className="row" style={{ marginTop: 12 }}>
              <label>
                数量
                <input value={fundAmount} onChange={(e) => setFundAmount(e.target.value)} inputMode="decimal" style={{ width: 120 }} />
              </label>
              <button className="btn" disabled={!!busy} onClick={fund} style={{ alignSelf: "end" }}>
                领取并包装
              </button>
            </div>
            {cBal && (
              <div className="row" style={{ marginTop: 16 }}>
                <span className="hint">cDEMO 余额</span>
                <Cipher handle={cBal.handle} value={cBal.value} />
                {!cBal.value && funded && (
                  <button className="btn ghost" disabled={!!busy} onClick={decryptBalance}>
                    解密查看
                  </button>
                )}
              </div>
            )}
          </div>
        </li>

        <li className={isOp ? "done" : ""}>
          <div className="panel">
            <h2>授权工厂合约</h2>
            <p className="hint">
              ERC-7984 没有 approve 额度，而是授权一个 operator 在一段时间内代你转账。工厂会在创建时从你这里转出各钱包的加密金额。
            </p>
            {isOp ? (
              <p className="status ok">已授权工厂 {short(FACTORY.address)}。</p>
            ) : (
              <button className="btn" disabled={!!busy} onClick={approveFactory} style={{ marginTop: 12 }}>
                授权 7 天
              </button>
            )}
          </div>
        </li>

        <li className={batches.length > 0 && batches.every((b) => b.state === "done") ? "done" : ""}>
          <div className="panel">
            <h2>导入分配名单并创建</h2>
            <p className="hint">
              每行一条：地址,金额（cDEMO）。也可以直接选一个 CSV 文件。同一地址出现多次会合并。每笔交易最多 {BATCH_SIZE} 个钱包，超出会自动分批。
            </p>
            <div className="row" style={{ margin: "12px 0" }}>
              <input type="file" accept=".csv,text/csv,text/plain" onChange={(e) => onFile(e.target.files?.[0])} />
            </div>
            <textarea value={csv} onChange={(e) => setCsv(e.target.value)} spellCheck={false} aria-label="分配名单" />

            <div className="row" style={{ marginTop: 12 }}>
              <label>
                几分钟后开始
                <input value={delayMin} onChange={(e) => setDelayMin(e.target.value)} inputMode="decimal" style={{ width: 90 }} />
              </label>
              <label>
                解锁总时长（分钟）
                <input value={durationMin} onChange={(e) => setDurationMin(e.target.value)} inputMode="decimal" style={{ width: 90 }} />
              </label>
              <label>
                cliff（分钟）
                <input value={cliffMin} onChange={(e) => setCliffMin(e.target.value)} inputMode="decimal" style={{ width: 90 }} />
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 6, alignSelf: "end", paddingBottom: 8 }}>
                <input type="checkbox" checked={revocable} onChange={(e) => setRevocable(e.target.checked)} />
                允许我撤销未解锁部分
              </label>
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <label style={{ flex: 1 }}>
                审计员地址（可选，只读，能解密这一批所有钱包的额度）
                <input
                  value={auditor}
                  onChange={(e) => setAuditor(e.target.value)}
                  placeholder="0x…，留空表示不设审计员"
                  spellCheck={false}
                  className="mono"
                />
              </label>
            </div>
            {auditor.trim() && !isAddress(auditor.trim()) && <p className="status err">审计员地址格式不对。</p>}

            {parsed.errors.length > 0 && (
              <ul className="status err">
                {parsed.errors.slice(0, 6).map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            )}

            <p className="hint" style={{ marginTop: 12 }}>
              {parsed.plans.length} 个受益人，合计 {fmt(total)} cDEMO，分 {nBatches} 笔交易；
              时长 {fmtDuration(Math.round(+durationMin * 60) || 0)}
              {parsed.merged ? `，合并了 ${parsed.merged} 条重复地址` : ""}
              {auditor.trim() && isAddress(auditor.trim()) ? `；审计员 ${short(auditor.trim())}` : ""}。
            </p>

            <button
              className="btn"
              disabled={
                !!busy ||
                !isOp ||
                parsed.plans.length === 0 ||
                parsed.errors.length > 0 ||
                (!!auditor.trim() && !isAddress(auditor.trim()))
              }
              onClick={create}
              style={{ marginTop: 8 }}
            >
              加密并创建 {parsed.plans.length} 个钱包
            </button>
            {!isOp && <p className="hint">先完成第 2 步授权。</p>}

            {batches.length > 0 && (
              <ul style={{ listStyle: "none", padding: 0, marginTop: 16 }}>
                {batches.map((b) => (
                  <li key={b.index} className={`status ${b.state === "failed" ? "err" : b.state === "done" ? "ok" : ""}`}>
                    第 {b.index + 1} 批（{b.size} 个）：
                    {{ waiting: "等待", encrypting: "加密中", signing: "等待签名", mining: "上链中", done: "完成", failed: "失败" }[b.state]}
                    {b.tx && (
                      <>
                        {" "}
                        <a className="mono" href={`${EXPLORER}/tx/${b.tx}`} target="_blank" rel="noreferrer">
                          {short(b.tx, 6)}
                        </a>
                      </>
                    )}
                    {b.error && ` — ${b.error}`}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </li>
      </ol>

      <section style={{ marginTop: 48 }}>
        <h2>由我管理的钱包</h2>
        <p className="hint">按可撤销方筛选；设为不可撤销的钱包不会出现在这里，可以在公开账本里找到。</p>
        {mine === null ? (
          <p className="hint">读取中…</p>
        ) : mine.length === 0 ? (
          <p className="hint">还没有。完成上面三步后会出现在这里。</p>
        ) : (
          <table className="ledger" style={{ marginTop: 12 }}>
            <thead>
              <tr>
                <th>钱包</th>
                <th>受益人</th>
                <th>开始</th>
                <th>时长</th>
              </tr>
            </thead>
            <tbody>
              {mine.map((w) => (
                <tr key={w.wallet}>
                  <td>
                    <Link className="mono" href={`/wallet/?a=${w.wallet}`}>
                      {short(w.wallet)}
                    </Link>
                  </td>
                  <td className="mono">{short(w.beneficiary)}</td>
                  <td>{new Date(w.start * 1000).toLocaleString("zh-CN", { hour12: false })}</td>
                  <td>{fmtDuration(w.duration)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {busy && <p className="status">{busy}</p>}
      {msg && <p className={`status ${msg.kind}`}>{msg.text}</p>}
    </>
  );
}
