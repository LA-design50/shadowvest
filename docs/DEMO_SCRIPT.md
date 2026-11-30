# 演示视频脚本（约 2 分 45 秒）

## 录制前准备

**MetaMask 里准备 5 个账户，各有少量 SepoliaETH：**

| 账户 | 角色 | 至少需要 |
|---|---|---|
| 账户 1 | 项目方（部署者） | 0.05 |
| 账户 2 | Alice，受益人 | 0.005 |
| 账户 3 | Carol，受益人（演示撤销用） | 0.003 |
| 账户 4 | Bob，局外人（什么都看不到） | 0 |
| 账户 5 | 审计员（**只当审计员，不当受益人**） | 0.005 |

**提前 15 分钟发一批"演示批次"**（项目方页面，账户 1）：
- 名单 3 行：Alice 1200、Carol 800.5、再加一个任意地址 30
- 1 分钟后开始，时长 15 分钟，允许撤销，审计员填账户 5
- 录到 Alice 那一段时，进度大约在中段，"可以领取"会是一个非零数

**再准备一份"现场批次"CSV**，第 3 段在镜头前提交用。内容是 2 到 3 行新地址，就不会和演示批次重复。

**录屏设置**：浏览器缩放 110%；关掉其他标签页和通知；OBS 1080p；每次弹出 MetaMask 前停顿 1 秒，让观众看清在签什么。

## 分镜

| 时间 | 画面 | 旁白（英文） | 要点 |
|---|---|---|---|
| 0:00–0:12 | `/compare/` 顶部，鼠标慢慢扫过左表 | "Every token launch publishes its cap table. With standard vesting, anyone can see that the CEO holds six percent and the seed investors ten." | 痛点 |
| 0:12–0:25 | 滚到柱状图，悬停左图第 12 个月，再悬停右图同一根柱子 | "Unlock trackers turn that into a short-selling calendar: month twelve, five and a half million tokens. With ShadowVest, you know something unlocks. Not how much." | 同一根柱子，左边有数，右边没有 |
| 0:25–0:45 | `/project/`，账户 1。粘贴现场批次 CSV，镜头停在"审计员地址"那一栏，点"加密并创建" | "The project uploads its allocations and names an auditor. Amounts are encrypted in the browser with Zama's FHE, and a factory creates one confidential vesting wallet per person." | 浏览器内加密 + 指定审计员 |
| 0:45–1:00 | 交易确认后切到首页公开账本，鼠标停在一个密文句柄上 | "This is what the world sees: who, and when. The amount column is raw ciphertext, straight from chain." | 公开账本 = 链上原样 |
| 1:00–1:32 | 点进 Alice 的钱包 → MetaMask 切到账户 2 → 受益人视角 → "签名查看我的额度"，等数字出现 → 点"领取" | "Only Alice can read her own allocation. One signature..." 等密文变数字 "...and the ciphertext decrypts in place. She claims what has vested." | **全片高潮** |
| 1:32–1:44 | MetaMask 切到账户 4（Bob），刷新同一页，点受益人视角，再点项目方视角 | "Bob opens the same wallet and sees nothing. Neither can the project that funded it." | 连出资方也看不到 |
| 1:44–2:02 | 切回账户 1 → 打开 Carol 的钱包 → 项目方视角 → 撤销，等退回金额解密出来 | "If someone leaves, the project revokes. Only the unvested part comes back, computed under encryption. Only the project sees how much." | 撤销只收回未解锁部分 |
| 2:02–2:25 | 切到账户 5 → 顶部"审计" → 点"生成快照并解密全部"，等表格填满，镜头停在底部合计行，Carol 那行带"已撤销"标签 → 点"导出 CSV" | "For compliance, the project can name a read-only auditor. One transaction, one signature, and every wallet in the batch decrypts, with totals and a CSV export. The auditor cannot move a single token." | **B 端卖点**：对公众保密，对审计透明 |
| 2:25–2:45 | GitHub README 架构图 → 终端里的 `39 passing` | "Built on OpenZeppelin's audited ERC-7984 contracts and the Zama protocol. Thirty-nine tests, live on Sepolia. ShadowVest: public schedules, private amounts." | 收尾：可信、已上线 |

## 剪辑提示

- 解密要等 10 到 30 秒。剪辑时把等待加速 4 倍，并在画面角落标注 "sped up"，**不要直接剪掉**，评审能看出来。
- 第 1:00 和 2:02 两段是全片的两个高潮。数字出现那一刻保留原速，至少停 1 秒。
- 每段可以单独录，最后拼接。哪一段录砸了，只重录那一段就行。
- 镜头里不要出现助记词、私钥、`hardhat vars` 的输出或 Vercel 后台。
- 导出 1080p，上传 YouTube 并设为"不公开"，把链接放进 README 顶部和申请表。

## 如果超时

需要压回 2 分 30 秒以内时，按这个顺序删：
1. 删掉 Bob 那段（1:32–1:44），旁白并入下一段："...and nobody else, not even the funder."
2. 第 0:45 的账本段缩短到 8 秒。
