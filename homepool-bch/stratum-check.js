#!/usr/bin/env node
// Stratum V1 self-test for a solo pool. No dependencies.
//
// Usage: node stratum-check.js <host> <port> <address[.worker]> [--expect-script <hex>] [--difficulty <n>] [--no-share]
//                               [--node-cli "<bitcoin-cli command>"] [--proposal-wait <seconds>]
//
// 1. Subscribes and authorizes as <address>.<worker>.
// 2. Rebuilds the coinbase transaction from the first mining.notify and prints
//    its outputs. With --expect-script, fails unless the coinbase has exactly
//    one output that pays that scriptPubKey, and has no SegWit marker.
// 3. With --node-cli, asks the node to validate the pool's block: it fetches
//    the node's own template, checks that the pool's merkle root commits to
//    the same transactions, builds the full block the pool would submit, and
//    sends it with getblocktemplate in "proposal" mode. The node then checks
//    everything except the proof of work. If the pool's job is older than the
//    node's template, it waits for the pool's next job (--proposal-wait,
//    default 200 seconds).
// 4. Unless --no-share is given, CPU-mines one low-difficulty share and
//    submits it. Exit code 0 means every requested check passed.
const net = require('net');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); return i === -1 ? null : args.splice(i, 2)[1]; };
const expectScript = (flag('--expect-script') || '').toLowerCase() || null;
const suggested = Number(flag('--difficulty') || 0.0005);
const nodeCli = flag('--node-cli');
const proposalWaitMs = Number(flag('--proposal-wait') || 200) * 1000;
const noShareIndex = args.indexOf('--no-share');
const noShare = noShareIndex !== -1;
if (noShare) args.splice(noShareIndex, 1);
const [host, port, user] = args;
if (!host || !port || !user) { console.error('usage: stratum-check.js <host> <port> <address[.worker]> [--expect-script <hex>] [--difficulty <n>] [--no-share] [--node-cli "<bitcoin-cli command>"] [--proposal-wait <seconds>]'); process.exit(64); }

const sha256d = b => crypto.createHash('sha256').update(crypto.createHash('sha256').update(b).digest()).digest();
const DIFF1 = 0xffffn << 208n;
let extranonce1, extranonce2Size, difficulty = suggested, started = false;
let proposalDone = nodeCli == null, coinbaseChecked = false, proposalDeadline = 0, proposalTimer = null;

const sock = net.connect(Number(port), host);
sock.setTimeout(120000, () => { console.error('FAIL: timeout'); process.exit(2); });
sock.on('error', e => { console.error('FAIL: socket error', e.message); process.exit(2); });
sock.on('connect', () => {
    sock.write(JSON.stringify({ id: 1, method: 'mining.subscribe', params: ['stratum-check/1.0'] }) + '\n');
    sock.write(JSON.stringify({ id: 2, method: 'mining.suggest_difficulty', params: [suggested] }) + '\n');
    sock.write(JSON.stringify({ id: 3, method: 'mining.authorize', params: [user, 'x'] }) + '\n');
});

let buf = '';
sock.on('data', d => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (line.trim()) handle(JSON.parse(line));
    }
});

function handle(msg) {
    if (msg.id === 1 && msg.result) { extranonce1 = msg.result[1]; extranonce2Size = msg.result[2]; console.log(`subscribed: extranonce1=${extranonce1} extranonce2_size=${extranonce2Size}`); }
    if (msg.id === 3) {
        if (msg.result !== true) { console.error('FAIL: authorize rejected', JSON.stringify(msg)); process.exit(3); }
        console.log('authorized');
    }
    if (msg.method === 'mining.set_difficulty') { difficulty = msg.params[0]; console.log('difficulty', difficulty); }
    if (msg.method === 'mining.notify' && !started) { started = true; proposalDeadline = Date.now() + proposalWaitMs; setTimeout(() => onJob(msg.params), 300); }
    else if (msg.method === 'mining.notify' && !proposalDone) { onJob(msg.params); }
    if (msg.id === 100) {
        if (msg.result === true) { console.log('PASS: share accepted'); setTimeout(() => process.exit(0), 500); }
        else { console.error('FAIL: share rejected', JSON.stringify(msg)); process.exit(4); }
    }
}

function readVarInt(b, o) {
    const f = b[o];
    if (f < 0xfd) return [f, o + 1];
    if (f === 0xfd) return [b.readUInt16LE(o + 1), o + 3];
    if (f === 0xfe) return [b.readUInt32LE(o + 1), o + 5];
    return [Number(b.readBigUInt64LE(o + 1)), o + 9];
}

function parseCoinbase(tx) {
    let o = 4;
    const segwitMarker = tx[4] === 0x00;
    if (segwitMarker) o += 2;
    let n; [n, o] = readVarInt(tx, o);
    if (n !== 1) throw new Error('coinbase must have one input');
    o += 36;
    let len; [len, o] = readVarInt(tx, o);
    const scriptSig = tx.subarray(o, o + len); o += len + 4;
    let outCount; [outCount, o] = readVarInt(tx, o);
    const outs = [];
    for (let i = 0; i < outCount; i++) {
        const value = tx.readBigUInt64LE(o); o += 8;
        [len, o] = readVarInt(tx, o);
        outs.push({ value, script: tx.subarray(o, o + len).toString('hex') }); o += len;
    }
    return { version: tx.readUInt32LE(0), segwitMarker, scriptSig, outs, size: tx.length };
}

function varInt(n) {
    if (n < 0xfd) return Buffer.from([n]);
    if (n <= 0xffff) { const b = Buffer.alloc(3); b[0] = 0xfd; b.writeUInt16LE(n, 1); return b; }
    const b = Buffer.alloc(5); b[0] = 0xfe; b.writeUInt32LE(n, 1); return b;
}

function nodeCall(args, stdin) {
    const parts = nodeCli.trim().split(/\s+/);
    const result = spawnSync(parts[0], [...parts.slice(1), ...args], { input: stdin, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    if (result.status !== 0) throw new Error(`node command failed: ${(result.stderr || result.error || '').toString().trim()}`);
    return result.stdout.trim();
}

function merkleRoot(hashes) {
    let level = hashes;
    while (level.length > 1) {
        const next = [];
        for (let i = 0; i < level.length; i += 2) next.push(sha256d(Buffer.concat([level[i], level[i + 1] || level[i]])));
        level = next;
    }
    return level[0];
}

// Returns true when the node accepted the proposal, false when the pool's job
// and the node's template hold different transactions (try the next job).
function propose(coinbase, header, stratumRoot, prevHash) {
    const template = JSON.parse(nodeCall(['getblocktemplate', '{"mode":"template"}']));
    if (template.previousblockhash !== Buffer.from(prevHash).reverse().toString('hex')) {
        console.log('proposal: the node is on a newer block than this job; waiting for the next job');
        return false;
    }
    const txids = template.transactions.map(tx => Buffer.from(tx.txid, 'hex').reverse());
    const root = merkleRoot([sha256d(coinbase), ...txids]);
    if (!root.equals(stratumRoot)) {
        console.log(`proposal: the node's template (${txids.length} transactions) differs from this job; waiting for the next job`);
        return false;
    }
    const block = Buffer.concat([header, varInt(txids.length + 1), coinbase, ...template.transactions.map(tx => Buffer.from(tx.data, 'hex'))]);
    const answer = nodeCall(['-stdin', 'getblocktemplate'], JSON.stringify({ mode: 'proposal', data: block.toString('hex') }) + '\n');
    if (answer !== 'null' && answer !== '') {
        console.error(`FAIL: the node rejected the pool's block: ${answer}`);
        process.exit(7);
    }
    console.log(`PASS: the node accepted the pool's block as a proposal (height ${template.height}, ${txids.length + 1} transactions, ${block.length} bytes, coinbase value ${template.coinbasevalue})`);
    return true;
}

function onJob([jobId, prevHashSwapped, cb1, cb2, branches, versionHex, bitsHex, ntimeHex]) {
    const extranonce2 = '00'.repeat(extranonce2Size - 1) + '2a';
    const coinbase = Buffer.from(cb1 + extranonce1 + extranonce2 + cb2, 'hex');
    const parsed = parseCoinbase(coinbase);
    if (coinbaseChecked) { return afterCoinbase(coinbase, jobId, prevHashSwapped, branches, versionHex, bitsHex, ntimeHex, extranonce2); }
    coinbaseChecked = true;
    const heightLen = parsed.scriptSig[0];
    const height = parsed.scriptSig.subarray(1, 1 + heightLen).readUIntLE(0, heightLen);
    console.log(`job ${jobId}: height=${height} version=${versionHex} bits=${bitsHex} merkle_branches=${branches.length}`);
    console.log(`coinbase: ${parsed.size} bytes, tx version ${parsed.version}, scriptSig ${parsed.scriptSig.length} bytes, segwit marker: ${parsed.segwitMarker}`);
    parsed.outs.forEach((out, i) => console.log(`  output ${i}: ${out.value} sat -> ${out.script}`));
    if (expectScript != null) {
        const problems = [];
        if (parsed.segwitMarker) problems.push('coinbase has a SegWit marker');
        if (parsed.outs.length !== 1) problems.push(`expected exactly 1 output, found ${parsed.outs.length}`);
        if (parsed.outs.some(out => out.script.startsWith('6a24aa21a9ed'))) problems.push('coinbase has a witness commitment output');
        if (parsed.outs[0]?.script !== expectScript) problems.push(`output 0 pays ${parsed.outs[0]?.script}, expected ${expectScript}`);
        if (parsed.scriptSig.length < 2 || parsed.scriptSig.length > 100) problems.push('scriptSig length outside 2..100');
        if (problems.length) { console.error('FAIL: ' + problems.join('; ')); process.exit(5); }
        console.log('PASS: coinbase pays the expected script only');
    }
    afterCoinbase(coinbase, jobId, prevHashSwapped, branches, versionHex, bitsHex, ntimeHex, extranonce2);
}

function afterCoinbase(coinbase, jobId, prevHashSwapped, branches, versionHex, bitsHex, ntimeHex, extranonce2) {
    let root = sha256d(coinbase);
    for (const b of branches) root = sha256d(Buffer.concat([root, Buffer.from(b, 'hex')]));
    const prev = Buffer.from(prevHashSwapped, 'hex');
    for (let i = 0; i < 32; i += 4) prev.subarray(i, i + 4).reverse();
    const header = Buffer.alloc(80);
    header.writeUInt32LE(parseInt(versionHex, 16), 0);
    prev.copy(header, 4);
    root.copy(header, 36);
    header.writeUInt32LE(parseInt(ntimeHex, 16), 68);
    header.writeUInt32LE(parseInt(bitsHex, 16), 72);

    if (!proposalDone) {
        header.writeUInt32LE(0, 76);
        if (propose(coinbase, header, root, prev)) {
            proposalDone = true;
            clearTimeout(proposalTimer);
        } else {
            if (Date.now() > proposalDeadline) { console.error('FAIL: no job matched the node template in time; run the check again'); process.exit(8); }
            if (proposalTimer == null) proposalTimer = setTimeout(() => { console.error('FAIL: no job matched the node template in time; run the check again'); process.exit(8); }, proposalDeadline - Date.now() + 1000);
            return;
        }
    }
    if (noShare) { process.exit(0); }

    const target = DIFF1 * 1000000000n / BigInt(Math.max(1, Math.round(difficulty * 1000000000)));
    const start = Date.now();
    for (let nonce = 0; nonce <= 0xffffffff; nonce++) {
        header.writeUInt32LE(nonce, 76);
        const h = sha256d(header);
        if (h[31] !== 0) continue;
        if (BigInt('0x' + Buffer.from(h).reverse().toString('hex')) <= target) {
            console.log(`share found: nonce ${nonce} after ${Date.now() - start} ms, hash ${Buffer.from(h).reverse().toString('hex')}`);
            sock.write(JSON.stringify({ id: 100, method: 'mining.submit', params: [user, jobId, extranonce2, ntimeHex, nonce.toString(16).padStart(8, '0')] }) + '\n');
            return;
        }
    }
    console.error('FAIL: nonce space exhausted'); process.exit(6);
}
