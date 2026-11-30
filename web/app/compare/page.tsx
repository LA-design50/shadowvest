"use client";

import Link from "next/link";
import { useMemo, useState } from "react";

/**
 * 对比页：同一份分配表，用普通 ERC-20 Vesting 和用 ShadowVest 发放时，旁观者分别能推出什么。
 * 左右两侧数据完全相同（示例数据），差别只在链上可见性。
 */

type Alloc = { who: string; role: string; amount: number; cliffM: number; durationM: number; startM: number };

const SUPPLY = 100_000_000;
const ALLOCS: Alloc[] = [
  { who: "0x4f2a…91c3", role: "CEO", amount: 6_000_000, cliffM: 12, durationM: 36, startM: 0 },
  { who: "0x8d10…a7e2", role: "CTO", amount: 4_500_000, cliffM: 12, durationM: 36, startM: 0 },
  { who: "0x1b77…0f4d", role: "工程团队（4 人）", amount: 4_000_000, cliffM: 12, durationM: 36, startM: 0 },
  { who: "0xa93e…55b0", role: "种子轮投资人 A", amount: 7_000_000, cliffM: 6, durationM: 18, startM: 0 },
  { who: "0x6c05…d218", role: "种子轮投资人 B", amount: 3_000_000, cliffM: 6, durationM: 18, startM: 0 },
  { who: "0xe41f…3a9c", role: "顾问", amount: 1_200_000, cliffM: 3, durationM: 12, startM: 0 },
];
const MONTHS = 36;

const n = (v: number) => v.toLocaleString("zh-CN", { maximumFractionDigits: 0 });
const pct = (v: number) => `${((v / SUPPLY) * 100).toFixed(1)}%`;

/** 每月新增解锁量（cliff 当月一次性补齐，之后线性） */
function monthly(a: Alloc): number[] {
  const out = Array(MONTHS + 1).fill(0);
  let prev = 0;
  for (let m = 0; m <= MONTHS; m++) {
    const t = m - a.startM;
    const vested = t < a.cliffM ? 0 : Math.min(1, t / a.durationM) * a.amount;
    out[m] = vested - prev;
    prev = vested;
  }
  return out;
}

/** 确定性的示意句柄（32 位整数运算，避免浮点精度丢失） */
const fakeHandle = (seed: number) => {
  let x = (seed * 0x9e3779b1) | 0;
  let s = "0x";
  for (let i = 0; i < 10; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    x = Math.imul(x, 0x2c1b3c6d) ^ (x >>> 15);
    s += ((x >>> 4) & 15).toString(16);
  }
  return s + "…";
};

export default function ComparePage() {
  const [hover, setHover] = useState<number | null>(null);

  const series = useMemo(() => {
    const m = Array(MONTHS + 1).fill(0);
    for (const a of ALLOCS) monthly(a).forEach((v, i) => (m[i] += v));
    return m;
  }, []);
  const max = Math.max(...series);
  const peak = series.indexOf(max);
  const totalLocked = ALLOCS.reduce((s, a) => s + a.amount, 0);
  const investors = ALLOCS.filter((a) => a.role.includes("投资人")).reduce((s, a) => s + a.amount, 0);

  return (
    <>
      <h1>同一份分配表，两种发放方式。</h1>
      <p className="lede">
        左边用普通 ERC-20 锁仓合约发放，右边用 ShadowVest 发放。两边的名单、金额、时间表完全相同（示例数据），
        区别只在于打开区块浏览器的人能看到什么、能推出什么。
      </p>

      <div className="split compare">
        <section className="panel">
          <h2>普通 ERC-20 Vesting</h2>
          <p className="hint">每个锁仓合约的余额都是明文，任何人都能拉出完整的股权结构表。</p>
          <table className="ledger compact">
            <thead>
              <tr>
                <th>地址</th>
                <th>身份（可被关联）</th>
                <th style={{ textAlign: "right" }}>数量</th>
                <th style={{ textAlign: "right" }}>占总量</th>
              </tr>
            </thead>
            <tbody>
              {ALLOCS.map((a) => (
                <tr key={a.who}>
                  <td className="mono">{a.who}</td>
                  <td>{a.role}</td>
                  <td className="figure" style={{ textAlign: "right" }}>
                    {n(a.amount)}
                  </td>
                  <td style={{ textAlign: "right" }}>{pct(a.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="panel">
          <h2>ShadowVest</h2>
          <p className="hint">地址和时间表照样公开、可验证；每个钱包锁了多少，只是一串 FHE 密文。</p>
          <table className="ledger compact">
            <thead>
              <tr>
                <th>地址</th>
                <th>身份</th>
                <th style={{ textAlign: "right" }}>数量</th>
                <th style={{ textAlign: "right" }}>占总量</th>
              </tr>
            </thead>
            <tbody>
              {ALLOCS.map((a, i) => (
                <tr key={a.who}>
                  <td className="mono">{a.who}</td>
                  <td className="hint">无法判断</td>
                  <td style={{ textAlign: "right" }}>
                    <span className="cipher">{fakeHandle(i + 7)}</span>
                  </td>
                  <td className="hint" style={{ textAlign: "right" }}>
                    未知
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>

      <h2 style={{ marginTop: 48 }}>旁观者能推出什么</h2>
      <div className="split compare">
        <section className="panel">
          <ul className="leaks">
            <li>
              团队和投资人合计锁仓 <b>{n(totalLocked)}</b> 枚，占总量 <b>{pct(totalLocked)}</b>。
            </li>
            <li>
              两位种子轮投资人共持有 <b>{pct(investors)}</b>，按公开轮次估值可以倒推出他们的成本价。
            </li>
            <li>
              CEO 的 {pct(6_000_000)} 和 CTO 的 {pct(4_500_000)} 一目了然，薪酬与股权谈判在链上公开。
            </li>
            <li>
              第 <b>{peak}</b> 个月单月新增解锁 <b>{n(max)}</b> 枚，交易员会提前在这个日子之前布局做空。
            </li>
          </ul>
        </section>
        <section className="panel">
          <ul className="leaks">
            <li>能确认：有 {ALLOCS.length} 个地址在按时间表解锁，并且锁仓合约里确实有钱。</li>
            <li>不能确认：任何一个地址分到多少，也算不出团队和投资人的总占比。</li>
            <li>看不出谁是创始人、谁是投资人，薪酬和成本价不会泄露。</li>
            <li>知道哪几天有解锁，但不知道每次放出来多少，没法按金额精确押注砸盘日。</li>
          </ul>
        </section>
      </div>

      <h2 style={{ marginTop: 48 }}>每月新增解锁</h2>
      <p className="hint" style={{ maxWidth: "46em" }}>
        代币解锁追踪网站就是这样画图的。左边的柱高来自链上明文余额；右边只能看到哪几个月会有解锁发生。
      </p>
      <div className="split compare" style={{ marginTop: 16 }}>
        <section className="panel">
          <Bars series={series} max={max} hover={hover} setHover={setHover} plain />
          <p className="status" aria-live="polite">
            {hover === null ? "把鼠标移到柱子上查看当月解锁量。" : `第 ${hover} 个月：新增解锁 ${n(series[hover])} 枚（${pct(series[hover])}）`}
          </p>
        </section>
        <section className="panel">
          <Bars series={series} max={max} hover={hover} setHover={setHover} />
          <p className="status" aria-live="polite">
            {hover === null ? "同一时间轴。" : series[hover] > 0 ? `第 ${hover} 个月：有解锁发生，数量未知。` : `第 ${hover} 个月：没有解锁。`}
          </p>
        </section>
      </div>

      <div className="panel" style={{ marginTop: 48 }}>
        <h2>这不是示意图里才成立</h2>
        <p className="hint" style={{ maxWidth: "46em" }}>
          右边的效果已经在 Sepolia 测试网上运行：公开账本里每一行都是真实的 ERC-7984 保密代币钱包，金额列是链上原样的密文句柄，
          只有受益人签名后才能解密。
        </p>
        <div className="row" style={{ marginTop: 12 }}>
          <Link className="btn" href="/">
            查看公开账本
          </Link>
          <Link className="btn ghost" href="/project/">
            自己发一批试试
          </Link>
        </div>
      </div>
    </>
  );
}

function Bars({
  series,
  max,
  hover,
  setHover,
  plain = false,
}: {
  series: number[];
  max: number;
  hover: number | null;
  setHover: (i: number | null) => void;
  plain?: boolean;
}) {
  const W = 480;
  const H = 180;
  const gap = 2;
  const bw = W / series.length - gap;
  return (
    <svg viewBox={`0 0 ${W} ${H + 20}`} width="100%" role="img" aria-label={plain ? "每月解锁量柱状图" : "每月是否有解锁（数量未知）"} onMouseLeave={() => setHover(null)}>
      {series.map((v, i) => {
        const has = v > 0;
        const h = plain ? (v / max) * H : has ? H * 0.55 : 0;
        const x = i * (bw + gap);
        return (
          <g key={i} onMouseEnter={() => setHover(i)}>
            <rect x={x} y={0} width={bw + gap} height={H} fill="transparent" />
            {has && (
              <rect
                x={x}
                y={H - h}
                width={bw}
                height={h}
                rx={1.5}
                fill={plain ? "var(--unlock)" : "url(#hatch)"}
                stroke={!plain ? "var(--cipher)" : "none"}
                strokeWidth={!plain ? 0.6 : 0}
                opacity={hover === null || hover === i ? 1 : 0.45}
              />
            )}
          </g>
        );
      })}
      <defs>
        <pattern id="hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="5" height="5" fill="var(--cipher-soft)" />
          <line x1="0" y1="0" x2="0" y2="5" stroke="var(--cipher)" strokeWidth="1.4" />
        </pattern>
      </defs>
      <line x1={0} x2={W} y1={H} y2={H} stroke="var(--line)" />
      {[0, 12, 24, 36].map((m) => (
        <text key={m} x={m * (bw + gap)} y={H + 15} fontSize="11" fill="var(--muted)">
          {m === 0 ? "TGE" : `${m} 月`}
        </text>
      ))}
    </svg>
  );
}
