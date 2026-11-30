# ShadowVest

**Confidential token vesting on Ethereum, built on Zama FHE and ERC-7984.**
The schedule is public and verifiable. The amounts are ciphertext. Only the beneficiary can decrypt their own allocation.

- **Live demo (Sepolia):** https://shadowvest-2yjykoxkk-a431777096-7571s-projects.vercel.app
- **Why it matters:** see the [comparison page](https://shadowvest-2yjykoxkk-a431777096-7571s-projects.vercel.app/compare/)

> 中文简介：ShadowVest 是基于 Zama 全同态加密与 ERC-7984 保密代币标准的代币解锁（Vesting）工具。
> 解锁时间表在链上公开可验证，每个钱包锁了多少只是一串 FHE 密文，只有受益人签名后才能解密。

---

## The problem

Every token launch publishes its cap table. Standard vesting contracts hold plaintext ERC-20 balances, so anyone with a block explorer can see how much the CEO holds, what the seed investors paid per token, and exactly which day the biggest unlock lands. Unlock trackers turn that into short-selling calendars.

Teams want the verifiability of on-chain vesting without broadcasting the cap table.

## What ShadowVest does

| | Plain ERC-20 vesting | ShadowVest |
|---|---|---|
| Beneficiary address | public | public |
| Start / cliff / end | public | public |
| Amount locked per wallet | **public** | **FHE ciphertext** |
| Amount released so far | **public** | **FHE ciphertext** |
| Who can see the numbers | everyone | the beneficiary, plus an optional auditor named by the project. Not the funder, not the public |
| Revoke unvested part | varies | yes, computed under encryption |
| Compliance view | n/a | read-only auditor: decrypts every wallet in a batch, exports CSV, cannot move funds |

Flow:

1. The project wraps an ERC-20 into an ERC-7984 confidential token (1:1, 6 decimals).
2. It uploads an allocation CSV. Amounts are **encrypted in the browser**, then a factory clones one vesting wallet per beneficiary and funds it in the same transaction (5 wallets per tx).
3. Anyone can see the wallets, schedules and progress on the public ledger. The amount column shows the raw ciphertext handle.
4. The beneficiary signs once, and their total, vested, claimable and balance decrypt in place. They can claim at any time.
5. The project can revoke a wallet: only the still-unvested part comes back, computed with `FHE.select`, and only the project (and the auditor) can decrypt how much that was.
6. Optionally, the project names an **auditor** when creating a batch. The auditor snapshots up to 5 wallets per transaction through the factory, decrypts totals / vested / claimed / claimable, and exports a CSV. It cannot claim, revoke or transfer anything.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[Next.js app<br/>static export]
    SDK[Zama relayer SDK 0.4.x<br/>encrypt / userDecrypt]
    MM[MetaMask]
  end

  subgraph Sepolia
    ERC20[MockERC20<br/>plaintext, 18 dec]
    CT[ConfidentialWrappedToken<br/>ERC-7984 wrapper, 6 dec]
    F[ShadowVestingFactory<br/>clone + batch fund]
    W1[ShadowVestingWallet<br/>clone per beneficiary]
    W2[ShadowVestingWallet]
  end

  subgraph Zama
    COP[FHE coprocessor]
    REL[Relayer + KMS]
  end

  UI --> SDK
  UI --> MM
  MM -- wrap --> CT
  ERC20 -- locked 1:1 --> CT
  MM -- batchCreateAndFund<br/>encrypted amounts + proof --> F
  F -- CREATE2 clone --> W1 & W2
  F -- confidentialTransferFrom --> CT
  W1 -- release / revoke --> CT
  CT -. FHE ops .-> COP
  SDK -- input proof --> REL
  SDK -- signed user decrypt --> REL
```

### Contracts (`contracts/`)

| Contract | Based on | Adds |
|---|---|---|
| `ConfidentialWrappedToken` | OZ `ERC7984ERC20Wrapper` v0.5.3 | nothing, used as-is |
| `ShadowVestingWallet` | OZ `VestingWalletCliffConfidential` v0.5.3 | clone-safe `initialize` (re-sets the coprocessor), `snapshot()` for beneficiary or auditor, `revoke()` that returns only the unvested part |
| `ShadowVestingFactory` | OZ `VestingWalletConfidentialFactory` v0.5.3 | `batchCreateAndFund`: create missing clones and fund the whole batch with one input proof; `auditSnapshot`: auditor snapshots many wallets in one tx |

Design notes:

- **No branching on ciphertext.** Every encrypted condition uses `FHE.select`. Plain `if` is used only on plaintext timestamps and the revoke flag.
- **ACL is explicit.** Snapshot handles get `FHE.allowThis` + `FHE.allow(beneficiary)` + `FHE.allow(auditor)`. Uninitialised handles (e.g. `vested` before start) are first turned into a real encrypted zero so they can be allowed. Balances follow the OZ ERC-7984 rules. The funder loses visibility once the tokens are in the wallet.
- **Auditor is read-only by construction.** It can only call `snapshot`. The factory's `auditSnapshot` checks, per wallet, that the wallet was created by this factory and that the caller is that wallet's auditor.
- **Clones and the coprocessor.** Clones don't run constructors, so `initialize()` calls `FHE.setCoprocessor(...)` again, as in OZ's own factory mock.
- **Batch size 5.** Measured at ~2.3M gas per new wallet (create + init + encrypted transfer). EIP-7825 caps a transaction at 16,777,216 gas, so 5 per tx leaves ~30% headroom. The frontend splits larger lists automatically.

### Tests

39 Hardhat tests on the FHEVM mock: decimals and wrapping, linear release at exact timestamps, cliff, snapshots including the `FHE.select` branch, batch funding of different amounts, deterministic addresses, re-initialisation guards, revoke at start / midpoint / after a partial claim, the auditor role (decrypts, batch snapshots, cannot move funds, cannot be spoofed), and access control: outsiders, including the funder, cannot decrypt balances, `released`, snapshots or revoke amounts.

```bash
cd contracts && npm install && npm test
```

### Frontend (`web/`)

Next.js 15 static export + ethers v6. The relayer SDK is loaded from Zama's CDN, the approach the SDK docs recommend for SSR frameworks.

| Page | Who |
|---|---|
| `/` Public ledger | anyone: every wallet, schedule and progress; amounts as ciphertext |
| `/wallet/?a=` | three lenses: public / beneficiary (decrypt + claim) / project (revoke) |
| `/project/` | wrap → authorise factory → CSV → encrypt → batch create |
| `/me/` | wallets for the connected beneficiary |
| `/audit/` | auditor: batch snapshot + decrypt every wallet it audits, totals, CSV export |
| `/compare/` | the same cap table under plain ERC-20 vesting vs ShadowVest |

```bash
cd web && npm install && npm run sync && npm run dev
```

## Deployed on Sepolia

| Contract | Address |
|---|---|
| MockERC20 | [`0x2a3045f8fbfC517f8C249aE1557846dfCE06b369`](https://sepolia.etherscan.io/address/0x2a3045f8fbfC517f8C249aE1557846dfCE06b369) |
| ConfidentialWrappedToken | [`0x33674868421b2E758f8AF8272C010A9976577606`](https://sepolia.etherscan.io/address/0x33674868421b2E758f8AF8272C010A9976577606) |
| ShadowVestingFactory | [`0x0b84de7831f2177152d873887a0949818977B219`](https://sepolia.etherscan.io/address/0x0b84de7831f2177152d873887a0949818977B219) |

## Limitations and next steps

- Schedules are public by design (verifiability). Hiding start/duration is possible but would need encrypted timestamps.
- Revoke is per wallet, designed for one token per wallet.
- The auditor is fixed at creation time; rotating it would need a re-grant function.
- Next: an encrypted "sum of allocations ≤ treasury" check, and support for real ERC-20s through the Zama wrappers registry.

## Stack

Solidity 0.8.27 · `@fhevm/solidity` 0.11.1 · `@openzeppelin/confidential-contracts` 0.5.3 · Hardhat + `@fhevm/hardhat-plugin` · Next.js 15 · ethers 6 · `@zama-fhe/relayer-sdk` 0.4.5

## License

MIT
