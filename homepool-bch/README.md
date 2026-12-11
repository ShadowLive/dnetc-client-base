# Bitcoin Cash support for Public Pool

This directory holds a patch that lets the [Public Pool](https://github.com/benjamin-wilson/public-pool)
Stratum V1 solo-mining pool work with a Bitcoin Cash node, and a tool that tests a running pool.
It is unrelated to the distributed.net client in the rest of this repository.

| File | Purpose |
|---|---|
| `public-pool-bch.patch` | The change, as a patch for Public Pool commit `96a9202`. |
| `patched-files.sha256` | SHA-256 of every file the patch adds or changes, after you apply it. |
| `stratum-check.js` | A dependency-free Node.js self-test for a running pool. |

## What the patch changes

The patch adds one setting, `COIN`. The default, `btc`, keeps the upstream behaviour. With
`COIN=bch`, the pool does the following:

- Builds a coinbase transaction with no witness and no witness commitment output.
- Asks the node for a block template without the `segwit` rule.
- Accepts CashAddr payout addresses, with or without the prefix: P2PKH, P2SH, P2SH32, and the
  token-aware forms. It also accepts legacy base58 P2PKH and P2SH addresses.
- Rejects SegWit and Taproot addresses. Bitcoin Cash has no SegWit, so coins sent to one are not safe.
- Stores each miner under one address key: the lower-case CashAddr with no prefix. The API accepts
  any spelling of the address.
- Refuses to start when `DEV_FEE_ADDRESS` is set to an address that is not a Bitcoin Cash address.
- Stops when `COIN` names one chain and the mainnet node follows the other.

## Apply and test the patch

```sh
git clone https://github.com/benjamin-wilson/public-pool.git
cd public-pool
git checkout 96a9202
git apply --check /path/to/public-pool-bch.patch
git apply /path/to/public-pool-bch.patch
sha256sum -c /path/to/patched-files.sha256
npm install
npx jest
```

The test run reports 15 suites and 121 tests.

## Configure the pool

Add the setting to the pool's `.env` file, and point the RPC settings at a Bitcoin Cash node, for
example Bitcoin Cash Node:

```
COIN=bch
```

Leave `DEV_FEE_ADDRESS` empty, or set it to a Bitcoin Cash address. Leave external share
submission disabled: its default target is a Bitcoin leaderboard.

Miners log in with `<address>.<worker>`. Use a CashAddr without the `bitcoincash:` prefix, so that
the address has letters and digits only.

## Test a running pool

`stratum-check.js` connects as a miner and checks the work the pool hands out:

```sh
node stratum-check.js <host> <port> <address>.selftest \
  --expect-script <scriptPubKey hex of the address> \
  --node-cli "bitcoin-cli <options>"
```

- `--expect-script` fails the test unless the coinbase has exactly one output, and that output pays
  the given script. Get the script from the node: `bitcoin-cli validateaddress <address>`.
- `--node-cli` builds the full block that the pool's job describes and sends it to the node with
  `getblocktemplate` in proposal mode. The node checks every rule except the proof of work.
- The tool then mines one low-difficulty share on the CPU and submits it. Add `--no-share` to skip
  this step.

Exit code 0 means every requested check passed.

## Limits

- The patch was tested against Bitcoin Cash Node 29.1.0 on regtest, and against real mainnet block
  data. The 20-minute difficulty rule of the Bitcoin Cash test networks is not handled.
- As in upstream Public Pool, the pool does not range-check the version bits or the `ntime` that a
  miner submits. A miner that sends values outside the negotiated range can produce a block that
  the node rejects.
- A legacy address that starts with `3` and was made by a Bitcoin SegWit wallet (P2SH-wrapped
  SegWit) is accepted, but its coins are not safely spendable on Bitcoin Cash. Use a Bitcoin Cash
  wallet's address.
