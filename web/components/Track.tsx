"use client";

import { useEffect, useState } from "react";

import { fmtTime, timeProgress } from "@/lib/vesting";

/** 时间表是公开信息：任何人都能看到解锁进度条，但看不到它对应多少钱 */
export function Track({
  start,
  cliff,
  end,
  revokedAt = 0,
  legend = true,
}: {
  start: number;
  cliff: number;
  end: number;
  revokedAt?: number;
  legend?: boolean;
}) {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(t);
  }, []);

  const p = timeProgress(start, end, now, revokedAt);
  const cliffPos = end > start ? (cliff - start) / (end - start) : 0;
  const beforeCliff = now < cliff && !revokedAt;

  return (
    <div>
      <div
        className="track"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(p * 100)}
        aria-label="按时间计算的解锁进度"
      >
        <div className="track-fill" style={{ width: `${beforeCliff ? 0 : p * 100}%` }} />
        {cliff > start && <div className="track-cliff" style={{ left: `${cliffPos * 100}%` }} title="cliff" />}
      </div>
      {legend && (
        <div className="track-legend">
          <span>开始 {fmtTime(start)}</span>
          <span>{revokedAt ? `已于 ${fmtTime(revokedAt)} 撤销` : `${Math.round(p * 100)}%`}</span>
          <span>结束 {fmtTime(end)}</span>
        </div>
      )}
    </div>
  );
}
