# ShadowVest Web

保密代币解锁的演示前端：Next.js 15（静态导出）+ ethers v6 + Zama relayer SDK 0.4.x（CDN 加载）。

| 页面 | 谁用 | 做什么 |
|---|---|---|
| `/` 公开账本 | 任何人 | 所有解锁钱包：受益人、时间表、按时间的进度，金额一栏是链上原样的 FHE 密文句柄 |
| `/wallet/?a=0x…` | 任何人 / 受益人 / 项目方 | 三种视角切换。受益人签名后密文原地解密成数字，并可领取；项目方可撤销未解锁部分 |
| `/project/` | 项目方 | 领 DEMO → 包装成 cDEMO → 授权工厂 → 导入 CSV → 浏览器内加密 → 每 5 个一批创建 |
| `/me/` | 受益人 | 分给当前地址的所有解锁钱包 |

## 本地运行

```bash
# 与合约项目并列放置：/www/wwwroot/shadowvest/shadowvest-web
cd shadowvest-web
npm install
npm run sync      # 从 ../shadowvest-contracts/deployments/sepolia 同步地址、ABI、部署区块
cp .env.example .env.local
npm run dev       # http://localhost:3000
```

`npm run sync` 很重要：它会写入工厂合约的部署区块号，公开账本从这个区块开始扫事件；不跑的话会退回到扫最近 20 万个区块，较慢。

先确认 relayer SDK 的 CDN 地址能访问（返回 200）：

```bash
curl -sI https://cdn.zama.org/relayer-sdk-js/0.4.5/relayer-sdk-js.umd.cjs | head -1
```

如果不是 200，把 `.env.local` 里的 `NEXT_PUBLIC_RELAYER_SDK_VERSION` 改成 `node_modules/@zama-fhe/relayer-sdk/package.json`（合约项目里）的版本号再试。

## 部署

```bash
npm run build     # 产出 out/ 纯静态目录
```

- **Vercel**：导入仓库，Framework 选 Next.js，构建命令 `npm run build`，输出目录 `out`。
- **宝塔 / nginx**：网站根目录指向 `out/`，并加上：

```nginx
location / {
    try_files $uri $uri/ $uri.html /index.html;
}
```

## 演示时切换身份

在 MetaMask 里导入开发助记词（与 Hardhat 用的同一个），第 1 个账户当项目方，第 2、3 个当受益人。页面会跟随 MetaMask 当前账户自动切换。

## 已知限制

- 受益人查看额度需要先发一笔 `snapshot` 交易，再签名解密（签名 1 天内复用，不会每次弹窗）。
- 浏览器不支持多线程 WASM 时（缺少 COOP/COEP 响应头），加密会慢一些但能用。
- "由我管理的钱包"按可撤销方筛选，不可撤销的钱包只在公开账本里出现。
