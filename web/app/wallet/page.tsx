"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";

import { Cipher } from "@/components/Cipher";
import { Track } from "@/components/Track";
import { EXPLORER, TOKEN } from "@/lib/config";
import { userDecrypt } from "@/lib/fhe";
import { errMsg, fmt, fmtDuration, fmtTime, readWallet, tokenAt, walletAt, type WalletChainState } from "@/lib/vesting";
import { sameAddr, short, useWallet } from "@/lib/wallet";

type Lens = "public" | "beneficiary" | "revoker";

type Mine = {
  total?: string;
  vested?: string;
  releasable?: string;
  released?: string;
  balance?: string;
  handles: { total: string; vested: string; releasable: string; released: string; balance: string };
  at: number;
};

export default function WalletPage() {
  return (
    <Suspense fallback={<p className="hint">加载中…</p>}>
      <WalletView />
    </Suspense>
  );
}

function WalletView() {
  const addr = useSearchParams()?.get("a") ?? "";
  const { account, getSigner } = useWallet();
  const [state, setState] = useState<WalletChainState | null>(null);
  const [lens, setLens] = useState<Lens>("public");
  const [mine, setMine] = useState<Mine | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [returned, setReturned] = useState<{ handle: string; value?: string } | null>(null);

  const load = useCallback(async () => {
    if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) return;
    setState(await readWallet(addr));
  }, [addr]);

  useEffect(() => {
    load().catch((e) => setMsg({ kind: "err", text: errMsg(e) }));
  }, [load]);

  if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) return <p className="status err">链接里缺少钱包地址（?a=0x…）。</p>;
  if (!state) return <p className="hint">正在读取钱包 {short(addr)}…</p>;

  const isBeneficiary = sameAddr(account, state.owner);
  const isRevoker = state.revoker !== "0x0000000000000000000000000000000000000000" && sameAddr(account, state.revoker);

  /** 受益人：生成快照（一笔交易）→ 一次签名解密五个数 */
  async function revealMine() {
    setMsg(null);
    try {
      const signer = await getSigner();
      const w = walletAt(addr, signer);
      setBusy("正在生成快照，请在钱包中确认交易…");
      await (await w.snapshot(TOKEN.address)).wait();
      const [s, releasedH, balanceH] = await Promise.all([
        walletAt(addr).snapshotOf(TOKEN.address),
        walletAt(addr).released(TOKEN.address),
        tokenAt().confidentialBalanceOf(await signer.getAddress()),
      ]);
      const handles = {
        total: s.totalAllocation as string,
        vested: s.vested as string,
        releasable: s.releasable_ as string,
        released: releasedH as string,
        balance: balanceH as string,
      };
      setMine({ handles, at: Number(s.timestamp) });
      setBusy("正在解密，首次需要在钱包中签名授权（1 天内有效）…");
      const [total, vested, releasable, released, balance] = await userDecrypt(signer, [
        { handle: handles.total, contractAddress: addr },
        { handle: handles.vested, contractAddress: addr },
        { handle: handles.releasable, contractAddress: addr },
        { handle: handles.released, contractAddress: addr },
        { handle: handles.balance, contractAddress: TOKEN.address },
      ]);
      setMine({
        handles,
        at: Number(s.timestamp),
        total: fmt(total),
        vested: fmt(vested),
        releasable: fmt(releasable),
        released: fmt(released),
        balance: fmt(balance),
      });
    } catch (e) {
      setMsg({ kind: "err", text: errMsg(e) });
    } finally {
      setBusy(null);
    }
  }

  async function release() {
    setMsg(null);
    try {
      const signer = await getSigner();
      setBusy("正在领取，请在钱包中确认交易…");
      await (await walletAt(addr, signer).release(TOKEN.address)).wait();
      setMsg({ kind: "ok", text: "已领取。下面的数字已按领取后的链上状态重新解密。" });
      await load();
      await revealMine();
    } catch (e) {
      setMsg({ kind: "err", text: errMsg(e) });
    } finally {
      setBusy(null);
    }
  }

  async function revoke() {
    if (!window.confirm("撤销后，尚未解锁的部分会退回你的地址，受益人只能领取到目前为止已解锁的额度。此操作不可撤回。继续吗？")) return;
    setMsg(null);
    try {
      const signer = await getSigner();
      setBusy("正在撤销，请在钱包中确认交易…");
      const w = walletAt(addr, signer);
      const receipt = await (await w.revoke(TOKEN.address)).wait();
      let handle = "";
      for (const log of receipt.logs) {
        const parsed = w.interface.parseLog(log);
        if (parsed?.name === "VestingRevoked") handle = parsed.args.returnedAmount as string;
      }
      await load();
      if (!handle) throw new Error("交易成功，但没找到 VestingRevoked 事件");
      setReturned({ handle });
      setBusy("正在解密退回金额…");
      const [v] = await userDecrypt(signer, [{ handle, contractAddress: TOKEN.address }]);
      setReturned({ handle, value: fmt(v) });
      setMsg({ kind: "ok", text: "已撤销，未解锁部分已退回。" });
    } catch (e) {
      setMsg({ kind: "err", text: errMsg(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <h1 style={{ fontSize: "var(--t-xl)" }}>
        解锁钱包 <span className="mono">{short(addr, 6)}</span>
      </h1>
      <p className="lede">
        受益人 <span className="mono">{short(state.owner)}</span>
        {state.revokedAt ? (
          <>
            {" "}
            · <span className="tag revoked">已撤销</span>
          </>
        ) : null}
      </p>

      <div className="lens" role="group" aria-label="切换视角">
        <button aria-pressed={lens === "public"} onClick={() => setLens("public")}>
          公开视角
        </button>
        <button aria-pressed={lens === "beneficiary"} onClick={() => setLens("beneficiary")}>
          受益人视角
        </button>
        <button aria-pressed={lens === "revoker"} onClick={() => setLens("revoker")}>
          项目方视角
        </button>
      </div>

      <div className="panel" style={{ marginBottom: 20 }}>
        <Track start={state.start} cliff={state.cliff} end={state.end} revokedAt={state.revokedAt} />
        <dl className="facts">
          <div className="fact">
            <dt>开始</dt>
            <dd>{fmtTime(state.start)}</dd>
          </div>
          <div className="fact">
            <dt>cliff</dt>
            <dd>{state.cliff > state.start ? fmtTime(state.cliff) : "无"}</dd>
          </div>
          <div className="fact">
            <dt>总时长</dt>
            <dd>{fmtDuration(state.end - state.start)}</dd>
          </div>
        </dl>
      </div>

      {lens === "public" && (
        <div className="panel">
          <h2>任何人能看到的</h2>
          <p className="hint">这些是链上原样数据。没有受益人的签名，任何人（包括出资的项目方）都无法把它们还原成金额。</p>
          <dl className="facts">
            <div className="fact">
              <dt>钱包当前锁仓余额</dt>
              <dd>
                <Cipher handle={state.balanceHandle} chars={14} />
              </dd>
            </div>
            <div className="fact">
              <dt>累计已领取</dt>
              <dd>
                <Cipher handle={state.releasedHandle} chars={14} />
              </dd>
            </div>
            <div className="fact">
              <dt>可撤销方</dt>
              <dd className="mono">{state.revoker.endsWith("0000000000") ? "不可撤销" : short(state.revoker)}</dd>
            </div>
          </dl>
          <a href={`${EXPLORER}/address/${addr}`} target="_blank" rel="noreferrer">
            在 Etherscan 上核对这个钱包
          </a>
        </div>
      )}

      {lens === "beneficiary" && (
        <div className="panel">
          <h2>受益人看到的</h2>
          {!isBeneficiary ? (
            <p className="hint">
              用受益人地址 <span className="mono">{short(state.owner)}</span> 连接钱包后，才能解密这些数字。
              {account ? " 当前连接的地址不是受益人，可以在 MetaMask 里切换账户。" : ""}
            </p>
          ) : (
            <>
              <div className="split" style={{ margin: "20px 0" }}>
                <div>
                  <div className="hint">分配总额</div>
                  <Cipher big handle={mine?.handles.total ?? ""} value={mine?.total} />
                </div>
                <div>
                  <div className="hint">现在可以领取</div>
                  <Cipher big handle={mine?.handles.releasable ?? ""} value={mine?.releasable} />
                </div>
                <div>
                  <div className="hint">已解锁（含已领取）</div>
                  <Cipher big handle={mine?.handles.vested ?? ""} value={mine?.vested} />
                </div>
                <div>
                  <div className="hint">我的 cDEMO 余额</div>
                  <Cipher big handle={mine?.handles.balance ?? ""} value={mine?.balance} />
                </div>
              </div>
              {mine?.at ? <p className="hint">快照时间 {fmtTime(mine.at)}，单位 cDEMO。</p> : null}
              <div className="row">
                <button className="btn" disabled={!!busy} onClick={revealMine}>
                  {mine?.total ? "刷新我的额度" : "签名查看我的额度"}
                </button>
                <button
                  className="btn unlock"
                  disabled={!!busy || !mine?.releasable || mine.releasable === "0"}
                  onClick={release}
                >
                  {mine?.releasable && mine.releasable !== "0" ? `领取 ${mine.releasable} cDEMO` : "领取"}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {lens === "revoker" && (
        <div className="panel">
          <h2>项目方看到的</h2>
          <p className="hint">
            项目方出资后，同样看不到这个钱包现在还剩多少、受益人领了多少。它唯一的特权是撤销：收回尚未解锁的部分。
          </p>
          {state.revoker.endsWith("0000000000") ? (
            <p>这个钱包创建时设为不可撤销。</p>
          ) : state.revokedAt ? (
            <p>已于 {fmtTime(state.revokedAt)} 撤销。</p>
          ) : !isRevoker ? (
            <p className="hint">
              用可撤销方地址 <span className="mono">{short(state.revoker)}</span> 连接钱包后才能撤销。
            </p>
          ) : (
            <button className="btn danger" disabled={!!busy} onClick={revoke}>
              撤销未解锁部分
            </button>
          )}
          {returned && (
            <div style={{ marginTop: 20 }}>
              <div className="hint">退回到你地址的金额</div>
              <Cipher big handle={returned.handle} value={returned.value} />
            </div>
          )}
        </div>
      )}

      {busy && <p className="status">{busy}</p>}
      {msg && <p className={`status ${msg.kind}`}>{msg.text}</p>}
    </>
  );
}
