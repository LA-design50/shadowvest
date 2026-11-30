# 演示视频脚本（约 2 分 40 秒）

录屏前准备：
- MetaMask 里准备好三个账户：**项目方**（开发助记词第 1 个）、**Alice**（第 2 个）、**Bob**（任意一个有少量 SepoliaETH 的账户）。
- 提前 15 分钟在项目方页面创建好一批"演示批次"：开始 1 分钟后，时长 10 分钟，3 个受益人。录到第 4 段时进度正好在中段。
- 浏览器缩放 110%，关掉其它标签页和通知。
- 每次签名前先在页面上停顿 1 秒，让观众看清在签什么。

| 时间 | 画面 | 旁白（英文，评审多为海外） | 中文要点 |
|---|---|---|---|
| 0:00–0:15 | `/compare/` 顶部，鼠标慢慢扫过左表 | "Every token launch publishes its cap table. With standard vesting, anyone can see that the CEO holds 6% and the seed investors 10%." | 痛点：普通锁仓公开股权结构 |
| 0:15–0:30 | 滚到柱状图，悬停第 12 个月 | "Unlock trackers turn that into a short-selling calendar: month 12, five and a half million tokens." 然后悬停右图同一根柱子："With ShadowVest, you know something unlocks. Not how much." | 同一根柱子，左边有数，右边只有"有解锁" |
| 0:30–0:55 | `/project/`，项目方账户。CSV 已粘贴好，点"加密并创建" | "The project uploads its allocations. Amounts are encrypted in the browser with Zama's FHE, and a factory creates one confidential vesting wallet per person, five per transaction." | 浏览器内加密 + 批量 |
| 0:55–1:15 | 交易确认后切到首页公开账本 | "This is what the world sees: who, and when. The amount column is raw ciphertext from chain." 鼠标停在一个密文句柄上 | 公开账本 = 链上原样 |
| 1:15–1:50 | 点进 Alice 的钱包 → MetaMask 切到 Alice → 受益人视角 → "签名查看我的额度" | "Only Alice can read her own allocation. One signature..." 等密文变成数字 "...and the ciphertext decrypts in place." 点"领取" | **全片高潮**：密文原地变数字 |
| 1:50–2:05 | MetaMask 切到 Bob，刷新同一页面 | "Bob sees the same wallet. He can't decrypt anything. Neither can the project that funded it." 切到"项目方视角"那段说明 | 连出资方也看不到 |
| 2:05–2:25 | 项目方账户 → 另一个钱包 → 项目方视角 → 撤销 | "If someone leaves, the project revokes. Only the unvested part comes back, computed under encryption with FHE.select. The amount returned is visible to the project alone." | 撤销只回收未解锁部分 |
| 2:25–2:40 | GitHub README 架构图 → 测试输出 31 passing | "Built on OpenZeppelin's audited ERC-7984 contracts and the Zama protocol, with 31 tests, live on Sepolia. ShadowVest: public schedules, private amounts." | 收尾：可信、已上线 |

## 录制提示

- 第 4 段解密可能要等十几秒。如果等太久，剪辑时把等待加速 4 倍，并在画面角落标注 "sped up"，不要直接剪掉，评审会看出来。
- 不要在镜头里露出助记词、`hardhat vars` 或私钥。
- 每段可以单独录，最后用剪辑软件拼接。用 OBS 录屏，导出 1080p。
- 视频上传 YouTube（不公开），把链接放进 README 和申请表。
