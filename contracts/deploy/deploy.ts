import { DeployFunction } from "hardhat-deploy/types";
import { HardhatRuntimeEnvironment } from "hardhat/types";

/**
 * 部署：MockERC20 + ConfidentialWrappedToken + ShadowVestingFactory
 * （ShadowVestingWallet 实现合约由工厂构造函数自动部署；钱包本身由 vest:* 任务 / 前端按需克隆）
 */
const func: DeployFunction = async function (hre: HardhatRuntimeEnvironment) {
  const { deployer } = await hre.getNamedAccounts();
  const { deploy } = hre.deployments;

  const underlying = await deploy("MockERC20", { from: deployer, args: ["Demo Token", "DEMO"], log: true });
  const cToken = await deploy("ConfidentialWrappedToken", {
    from: deployer,
    args: [underlying.address, "Confidential DEMO", "cDEMO", ""],
    log: true,
  });
  const factory = await deploy("ShadowVestingFactory", { from: deployer, log: true });

  console.log(`MockERC20:                ${underlying.address}`);
  console.log(`ConfidentialWrappedToken: ${cToken.address}`);
  console.log(`ShadowVestingFactory:     ${factory.address}`);
};

export default func;
func.id = "deploy_shadowvest_d3";
func.tags = ["ShadowVest"];
