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
  the shares that a miner sent before it disconnected, skips the other lines, and sends each block
  to the node once.
- Writes the statistics of an accepted share in the background, in the order of the shares, so that
  a slow database does not delay the next share. Each record keeps the difficulty and the time that
  its share came in with, and the hashrate of the connection and the time of the next save come
  from those times. For a share that is a block, they are the values from before the block goes to
  the node. Upstream finishes this write before it reads the next line from the miner.
- Keeps running when the difficulty check, which runs each minute for each miner, fails. Shares
  that give no time span, for example after a database stall, give no new difficulty. Upstream
  ends the pool process on this error.
- Keeps running when the database fails at the moment that a miner disconnects. The pool writes
  the error to its log and still releases the job subscription and the timers of that connection.
  Upstream ends the pool process on this error.
- Runs each step of the block record on its own: the notification still goes out when the pool
  cannot save the block in its database.
- Sends a block to the node again when the `submitblock` call fails, for example on a timeout or
  when the node is not reachable. It makes up to eight more attempts in about one minute, in the
  background. An answer from the node, also a rejection, ends the attempts. So does the error that
  the node cannot decode the block. At the first failure, the pool prints the block in its log
  and saves the block record, so that you can send the block with `submitblock` if the pool stops.
  It prints the block again if no attempt gets an answer. Only a text answer from the node, or the
  error with code -22, ends the attempts.
- Keeps running when the node cannot give a block template, or gives one that the pool cannot
  use, and asks again each second. Upstream ends the pool process on this error, which also ends
  the attempts to send a block. If the first template of a new block is not usable, the next job
  still tells the miners to drop the work for the old block. This applies when `COIN` is set, to
  `btc` or `bch`.
- Uses a limit of 10 seconds for an RPC call when `BITCOIN_RPC_TIMEOUT` is not set to a positive
  number. With no limit, a call that the node never answers holds a block back. This also applies
  when `COIN` is set, to `btc` or `bch`.
- Takes an HTTP answer that is not a JSON-RPC answer, for example an error page from a proxy, as a
  failed call. A JSON-RPC answer has a result, an error, and the ID of the request, and its error
  is empty or has a number as its code. Upstream takes any answer to `submitblock` with no error as
  success. This also applies when `COIN` is set, to `btc` or `bch`.
- Refuses a second `mining.authorize` on a connection when it names a different payout address.
  Jobs that the pool already sent on that connection pay the first address.
- Refuses to start when `COIN` or `NETWORK` is not valid, when `DEV_FEE_ADDRESS` is not a Bitcoin
  Cash address, or when external share submission is enabled. The pool prints the reason and exits
  with code 1.

When you set `COIN`, to `btc` or `bch`, the pool also checks the node before it sends work:

- The chain name that the node reports must fit `NETWORK`. With `NETWORK=testnet`, the name must be
  one that the nodes of that coin use: `test`, `test4`, `scale`, or `chip` for Bitcoin Cash, and
  `test`, `testnet4`, or `signet` for Bitcoin.
- On mainnet, the block hash at a checkpoint height must be the one for that coin. For Bitcoin
  Cash, the checkpoint is block 661648, which Bitcoin, Bitcoin SV, and eCash do not share.
- If the node is on a different chain or network, the pool stops. If the node gives no answer, an
  error, or an answer that is not complete, the pool sends no new work and checks again. A chain
  name is complete when it has letters and digits only.
- The pool repeats the check each time the node reports a new block count or a new chain name. On
  mainnet, this is one more `getblockhash` call for each block.
- The pool asks the node for its chain name and block count again before each block template, and
  takes the template only if the check passes. A block that a miner finds always goes to the node.
- The pool makes one template request for each check. It uses the template only if the template
  has every field that the pool reads, in the right form, and is for the block after the checked
  one. It does not read a template from the database, where upstream keeps templates for other
  pool processes, and it does not write one there. A slow database does not delay a job.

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

The test run reports 20 suites and 447 tests.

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
- If you replace the node with a node on another chain that reports the same chain name and the
  same block count, the pool finds the change at the next block, not before.
- While the node is down, connected miners keep the last job, and the pool does not disconnect
  them. Miners with a backup pool do not switch to it. The work is of no use until the node is back.
- If the node gets a new block between the check and the template request, the pool refuses that
  template and asks again one second later. The miners work on the old block for that second.
- The pool checks the form of a block template, not the range of each value. It relies on the node
  for templates that are correct.
- The check for a JSON-RPC answer applies to answers with an HTTP success status. Bitcoin Cash Node
  sends its errors with an HTTP error status, and the pool takes the error code from them as it is.
  Connect the pool to the node directly, not through a proxy that can answer in the node's place.
- As in upstream Public Pool, the pool rounds a suggested difficulty with 32-bit arithmetic. A
  suggestion of 2^31 or more gives a wrong difficulty, or none. This needs five or more shares
  within about one millisecond and no share after them before the next check. The check one minute
  later corrects it.
- A share line that a miner sends without a line end before it disconnects is not read.
- As in upstream Public Pool, the pool learns of a new block from a poll each 500 ms. If the
  regular template refresh sees the new block first, the pool sends a job for it without
  `clean_jobs`, and the poll then sends a second job with `clean_jobs` and drops the first one. A
  share for the first job that arrives after that gets the answer "Job not found", also when it is
  a block. The window is a few milliseconds.
- As in upstream Public Pool, a database error in one of the pool's regular cleanup jobs can end
  the pool process. The jobs run each five minutes, each hour, and each day. The container starts
  the pool again.
- The pool writes a block to its log after the first `submitblock` call returns, not before. If
  the pool process ends while that first call waits for the node, the log does not have the block.
- The reply to a block share waits for the first `submitblock` call, for at most the RPC time
  limit. Lines that the miner sent in the same piece of data wait with it.
- The statistics record of a block share is written after the node answers. If the miner sends
  another share in that time, that share is recorded first, and the block share is then counted at
  the time of that share, not at its own time.
- The times of the share records of a connection do not go back. If the clock of the pool host is
  set back, the statistics and the difficulty adjustment of each connection stop until the clock
  passes the old time again, or until the miner connects again. Shares and blocks are not affected.
- As in upstream Public Pool, a job is good for five minutes unless a new block comes first. The
  pool sends a new job each minute. A share for a job that is older than five minutes gets the
  answer "Job not found", also when it is a block.
- As in upstream Public Pool, the pool reads the cookie file of `BITCOIN_RPC_COOKIEFILE` once, when
  it starts. If the node writes a new cookie when it starts again, start the pool again too, or use
  a user name and password.
- As in upstream Public Pool, job IDs are valid for the whole pool. If a miner submits a job ID
  that the pool sent on another connection, a block still pays the address of the connection that
  got the job, but the block record names the connection that submitted it. A miner doesn't do this
  in normal operation.
- As in upstream Public Pool, the pool applies the version bits from a share with XOR. For the
  block version that Bitcoin Cash Node uses, `0x20000000`, the result is the same as the mask rule
  of BIP 310.
- As in upstream Public Pool, the pool compares floating-point difficulties to decide that a share
  is a block. The tests show that this never misses a hash at or below the target. A hash that is
  above the target by less than about one part in 10^15 can go to the node, which rejects it.
- A legacy address with a space before or after it is rejected. Bitcoin Cash Node accepts it.
- A legacy address that starts with `3` and was made by a Bitcoin SegWit wallet (P2SH-wrapped
  SegWit) is accepted, but its coins are not safely spendable on Bitcoin Cash. Use a Bitcoin Cash
  wallet's address.

## Change history

- **v8:** Changes after two reviews of v7: the times of the share records do not go back when the
  record of a block share comes after the record of a later share. v7 was not deployed.
- **v7:** Changes after two reviews of v6: the time of the statistics save comes from the times of
  the shares, the record of a block share keeps the difficulty and time from before the block goes
  to the node, and a database error at the end of a connection does not end the pool.
- **v6:** Changes after one more review of v5: the hashrate of a connection comes from the times
  of its shares, a template that the pool could not read leaves no trace in the comparison with
  the next template, and the last log line after the `submitblock` attempts is written for every
  kind of missing answer.
- **v5:** Changes after two more reviews: a share record keeps the difficulty and time of its
  share, the difficulty check cannot end the pool, stricter checks of the node's answers and of
  each block template, no template from or to the database, and a clean job after a template that
  the pool could not use.
- **v4:** Changes after three more independent reviews: a block share behind other lines on a
  closed connection, share statistics in the background, the block record steps on their own, the
  repeated node check, no stop on an incomplete answer from the node, the fixed list of test
  network names, the startup checks before the `API_PORT` check, no end of the pool on a template
  error, the early block print, the RPC time limit, and the check for JSON-RPC answers.
- **v3:** The pool sends a block again when the `submitblock` call fails.
- **v2:** Changes after three independent reviews: block submission before the reply and after a
  disconnect, the stricter node check with a Bitcoin Cash checkpoint, legacy P2SH32 addresses, the
  second-authorize rule, and the two new startup checks.
- **v1:** First version.
