import deployments from "./deployments.json";

export const CHAIN_ID = deployments.chainId; // Sepolia 11155111
export const CHAIN_ID_HEX = "0x" + CHAIN_ID.toString(16);
export const RPC_URL = process.env.NEXT_PUBLIC_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com";
export const RELAYER_SDK_VERSION = process.env.NEXT_PUBLIC_RELAYER_SDK_VERSION ?? "0.4.5";
export const RELAYER_SDK_URL = `https://cdn.zama.org/relayer-sdk-js/${RELAYER_SDK_VERSION}/relayer-sdk-js.umd.cjs`;

export const TOKEN = deployments.contracts.ConfidentialWrappedToken;
export const UNDERLYING = deployments.contracts.MockERC20;
export const FACTORY = deployments.contracts.ShadowVestingFactory;
export const WALLET_ABI = deployments.walletAbi;

export const CONF_DECIMALS = 6; // ERC-7984 包装后的精度
export const UNDERLYING_DECIMALS = 18;
export const BATCH_SIZE = 5; // 每笔交易创建的钱包数：实测 5 个 ≈ 11.4M gas，EIP-7825 单笔上限 16.78M
export const EXPLORER = "https://sepolia.etherscan.io";
