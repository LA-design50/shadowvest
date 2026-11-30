// 从合约项目的 hardhat-deploy 产物同步地址 / ABI / 部署区块到 lib/deployments.json
// 用法：node scripts/sync-deployments.mjs [合约项目路径]（默认依次尝试 ../contracts、../shadowvest-contracts）
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(
  process.argv[2] ?? (fs.existsSync("../contracts/hardhat.config.ts") ? "../contracts" : "../shadowvest-contracts"),
);
const dir = path.join(root, "deployments", "sepolia");
if (!fs.existsSync(dir)) {
  console.error(`找不到 ${dir}，请先在合约项目里执行 npx hardhat deploy --network sepolia`);
  process.exit(1);
}

const read = (name) => JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), "utf8"));
const pick = (name, withBlock = false) => {
  const d = read(name);
  const out = { address: d.address, abi: d.abi };
  if (withBlock) out.blockNumber = d.receipt?.blockNumber ?? 0;
  return out;
};

// 钱包实现合约没有单独的部署记录，ABI 从 artifacts 读取
const walletArtifact = path.join(root, "artifacts", "contracts", "ShadowVestingWallet.sol", "ShadowVestingWallet.json");
const walletAbi = JSON.parse(fs.readFileSync(walletArtifact, "utf8")).abi;

const out = {
  chainId: 11155111,
  contracts: {
    MockERC20: pick("MockERC20"),
    ConfidentialWrappedToken: pick("ConfidentialWrappedToken"),
    ShadowVestingFactory: pick("ShadowVestingFactory", true),
  },
  walletAbi,
};

fs.writeFileSync(new URL("../lib/deployments.json", import.meta.url), JSON.stringify(out, null, 1));
console.log("synced:");
for (const [k, v] of Object.entries(out.contracts)) console.log(`  ${k.padEnd(26)} ${v.address}${v.blockNumber ? `  (block ${v.blockNumber})` : ""}`);
