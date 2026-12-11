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
  token-aware forms. It also accepts legacy base58 P2PKH, P2SH, and P2SH32 addresses, as Bitcoin
  Cash Node does.
- Rejects SegWit and Taproot addresses. Bitcoin Cash has no SegWit, so coins sent to one are not safe.
- Stores each miner under one address key: the lower-case CashAddr with no prefix. The API accepts
  any spelling of the address.
- Sends a share that is a block to the node before it replies to the miner. A closed connection, a
  high session difficulty, or a database error does not hold the block back. The pool still reads
  the shares that a miner sent before it disconnected, and it sends each block to the node once.
- Sends a block to the node again when the `submitblock` call fails, for example on a timeout or
  when the node is not reachable. It makes up to eight more attempts in about one minute, in the
  background. An answer from the node, also a rejection, ends the attempts. If no attempt gets an
  answer, the pool prints the block in its log, so that you can send it with `submitblock`.
- Refuses a second `mining.authorize` on a connection when it names a different payout address.
  Jobs that the pool already sent on that connection pay the first address.
- Refuses to start when `COIN` is not valid, when `DEV_FEE_ADDRESS` is not a Bitcoin Cash address,
  or when external share submission is enabled.

When you set `COIN`, to `btc` or `bch`, the pool also checks the node before it sends work:

- The chain name that the node reports must fit `NETWORK`.
- On mainnet, the block hash at a checkpoint height must be the one for that coin. For Bitcoin
  Cash, the checkpoint is block 661648, which Bitcoin, Bitcoin SV, and eCash do not share.
- If the node gives a different answer, the pool stops. If the node gives no answer, the pool
  sends no work and checks again.

When you don't set `COIN`, the pool makes none of these checks and behaves as upstream does.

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

The test run reports 16 suites and 173 tests.

## Configure the pool

Add the setting to the pool's `.env` file, and point the RPC settings at a Bitcoin Cash node, for
example Bitcoin Cash Node:

```
COIN=bch
```

Leave `DEV_FEE_ADDRESS` empty to pay the whole reward to the miner. If you set it to a Bitcoin
Cash address, the pool pays 1.5% of each block to that address, as upstream does. Leave external
share submission disabled: its default target is a Bitcoin leaderboard, and the pool does not start
with it enabled. Give the Bitcoin Cash pool its own database: do not share one with a Bitcoin pool.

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

- The patch was tested against Bitcoin Cash Node 29.1.0 on regtest, against a Bitcoin Cash Node
  29.2.0 mainnet node in proposal mode, and against real mainnet block data. The 20-minute
  difficulty rule of the Bitcoin Cash test networks is not handled.
- As in upstream Public Pool, the pool does not range-check the version bits or the `ntime` that a
  miner submits, and it takes the job time from its own clock. A miner that sends values outside
  the negotiated range, or a pool host whose clock is far from the node's clock, can produce a
  block that the node rejects. Run the pool and the node on hosts with correct clocks.
- The pool parses every template transaction, as upstream does. This is fast for the block sizes
  on Bitcoin Cash today. It was not measured for blocks near the 32 MB limit.
- The pool does not compare its block size with the node's `sizelimit`. Bitcoin Cash Node reserves
  1,000 bytes for the coinbase transaction, and the pool's coinbase is at most about 250 bytes.
- A legacy address with a space before or after it is rejected. Bitcoin Cash Node accepts it.
- A legacy address that starts with `3` and was made by a Bitcoin SegWit wallet (P2SH-wrapped
  SegWit) is accepted, but its coins are not safely spendable on Bitcoin Cash. Use a Bitcoin Cash
  wallet's address.

## Change history

- **v3:** The pool sends a block again when the `submitblock` call fails.
- **v2:** Changes after three independent reviews: block submission before the reply and after a
  disconnect, the stricter node check with a Bitcoin Cash checkpoint, legacy P2SH32 addresses, the
  second-authorize rule, and the two new startup checks.
- **v1:** First version.
