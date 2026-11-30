# ShadowVest contracts

Confidential vesting on Zama FHEVM, built on OpenZeppelin Confidential Contracts v0.5.3.
See the [root README](../README.md) for the design overview.

```bash
npm install
npm test                                   # 31 tests on the FHEVM mock
npx hardhat deploy --network sepolia
npx hardhat --network sepolia vest:setup --amount 10000
npx hardhat --network sepolia vest:create --beneficiaries 0xA,0xB --amounts 100,250.5
npx hardhat --network sepolia vest:status  --wallet 0x... --signer 1
npx hardhat --network sepolia vest:release --wallet 0x... --signer 1
npx hardhat --network sepolia vest:revoke  --wallet 0x...
```

Scaffolded from [zama-ai/fhevm-hardhat-template](https://github.com/zama-ai/fhevm-hardhat-template);
its license is kept in `LICENSE-fhevm-hardhat-template`.
