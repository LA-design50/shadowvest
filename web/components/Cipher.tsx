"use client";

import { useEffect, useRef, useState } from "react";

const HEX = "0123456789abcdef";

/**
 * 全站唯一的动画：密文句柄在原地"解密"成数字。
 * value 为 undefined 时显示句柄（靛蓝密文）；拿到明文后，字符从左到右逐个落定成数字（琥珀前的最后一帧）。
 * 尊重 prefers-reduced-motion：直接显示结果。
 */
export function Cipher({
  handle,
  value,
  big = false,
  chars = 10,
}: {
  handle: string;
  value?: string;
  big?: boolean;
  chars?: number;
}) {
  const shortHandle = !handle
    ? "已加密"
    : handle === "0x" + "0".repeat(64)
      ? "未初始化"
      : `${handle.slice(0, 2 + chars)}…`;
  const [shown, setShown] = useState<string>(shortHandle);
  const [revealed, setRevealed] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    if (value === undefined) {
      setShown(shortHandle);
      setRevealed(false);
      return;
    }
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduce) {
      setShown(value);
      setRevealed(true);
      return;
    }
    const target = value;
    const total = 18; // 帧数
    let frame = 0;
    timer.current = window.setInterval(() => {
      frame++;
      const settled = Math.floor((frame / total) * target.length);
      let s = target.slice(0, settled);
      for (let i = settled; i < target.length; i++) s += HEX[Math.floor(Math.random() * 16)];
      setShown(s);
      if (frame >= total) {
        window.clearInterval(timer.current!);
        setShown(target);
        setRevealed(true);
      }
    }, 40);
    return () => {
      if (timer.current) window.clearInterval(timer.current);
    };
  }, [value, shortHandle]);

  const cls = revealed ? "figure" : "cipher";
  return (
    <span className={`${cls}${big ? " reveal-big" : ""}`} title={revealed ? undefined : handle} aria-live="polite">
      {shown}
    </span>
  );
}
