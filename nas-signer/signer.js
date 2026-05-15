const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const path = require('path');

// ====== 配置（通过环境变量传入） ======
const CLOUD_URL = process.env.CLOUD_URL || 'https://your-server.com';
const TOKEN = process.env.INTERNAL_TOKEN || '';
const POLL_INTERVAL = parseInt(process.env.POLL_INTERVAL || '300') * 1000;
const INTEGRITY_INTERVAL = parseInt(process.env.INTEGRITY_INTERVAL || '1800') * 1000;
const TRIAL_DAYS = parseInt(process.env.TRIAL_DAYS || '7');
const BACKUP_DIR = '/app/backup';
const PK_PATH = '/app/private_key.pem';

if (!TOKEN) {
    console.error('[FATAL] INTERNAL_TOKEN 环境变量未设置');
    process.exit(1);
}
if (!fs.existsSync(PK_PATH)) {
    console.error('[FATAL] private_key.pem 未找到，请放入 nas-signer/ 目录');
    process.exit(1);
}

const PRIVATE_KEY = fs.readFileSync(PK_PATH, 'utf8');
fs.mkdirSync(BACKUP_DIR, { recursive: true });

// ====== HTTPS 请求 ======
function api(method, path, body) {
    return new Promise((resolve, reject) => {
        const url = new URL(path, CLOUD_URL);
        const options = {
            method,
            headers: {
                'x-internal-token': TOKEN,
                'Content-Type': 'application/json'
            },
            rejectUnauthorized: true,
            timeout: 30000
        };
        const req = https.request(url, options, res => {
            let data = '';
            res.on('data', c => data += c);
            res.on('end', () => {
                try { resolve(JSON.parse(data)); }
                catch (e) { reject(new Error('JSON parse: ' + e.message + ' raw: ' + data.substring(0, 200))); }
            });
        });
        req.on('error', reject);
        req.on('timeout', () => { req.destroy(); reject(new Error('Request timeout')); });
        if (body) req.write(JSON.stringify(body));
        req.end();
    });
}

// ====== 签名逻辑 ======

function signTrial(fingerprint, days) {
    const now = Math.floor(Date.now() / 1000);
    const expiresAt = now + days * 86400;
    const payload = JSON.stringify({ fp: fingerprint, iat: now, exp: expiresAt });

    const sign = crypto.createSign('SHA256');
    sign.update(payload);
    sign.end();
    const sig = sign.sign(PRIVATE_KEY, 'base64url');

    return Buffer.from(payload).toString('base64url') + '.' + sig;
}

function signActivation(type, data) {
    if (type === 'enc') {
        const { encId, fingerprint } = data;
        const ts = Date.now();

        const idHash = crypto.createHash('md5').update(encId).digest().subarray(0, 4);
        const fpHash = crypto.createHash('md5').update(fingerprint).digest().subarray(0, 4);
        const tsBuf = Buffer.alloc(4);
        tsBuf.writeUInt32BE(Math.floor(ts / 1000));
        const sigData = Buffer.concat([idHash, fpHash, tsBuf]);

        const sign = crypto.createSign('SHA256');
        sign.update(sigData);
        sign.end();
        const sig = sign.sign(PRIVATE_KEY, 'base64url');

        const jsonData = {
            type: 'enc',
            id: encId.substring(0, 8),
            fp: fingerprint.substring(0, 12),
            ts
        };
        const combined = { d: jsonData, s: sig };
        const code = 'ENC-' + Buffer.from(JSON.stringify(combined))
            .toString('base64url')
            .replace(/(.{4})/g, '$1-')
            .replace(/-$/, '');
        return code;
    }

    if (type === 'app') {
        const { fingerprint } = data;
        const ts = Date.now();

        const buf = Buffer.alloc(12);
        buf.writeUInt32BE(Math.floor(ts / 1000), 0);
        const fpHash = crypto.createHash('md5').update(fingerprint).digest().subarray(0, 8);
        fpHash.copy(buf, 4);

        const sign = crypto.createSign('SHA256');
        sign.update(buf);
        sign.end();
        const sig = sign.sign(PRIVATE_KEY, 'base64url');

        const jsonData = {
            type: 'app',
            fp: fingerprint.substring(0, 12),
            ts
        };
        const combined = { d: jsonData, s: sig };
        const code = 'APP-' + Buffer.from(JSON.stringify(combined))
            .toString('base64url')
            .replace(/(.{4})/g, '$1-')
            .replace(/-$/, '');
        return code;
    }

    return null;
}

// ====== 轮询签名 ======
async function pollSignRequests() {
    try {
        const requests = await api('GET', '/internal/pending');

        if (!Array.isArray(requests) || requests.length === 0) return;

        console.log(`[${new Date().toISOString()}] 发现 ${requests.length} 个待签名请求`);

        for (const req of requests) {
            try {
                let token = null, activationCode = null;

                if (req.type === 'trial') {
                    token = signTrial(req.fingerprint, TRIAL_DAYS);
                    console.log(`  ✅ 试用签名: ${req.id} (${req.fingerprint.substring(0, 12)}...)`);
                } else if (req.type === 'activation') {
                    activationCode = signActivation(req.subtype || 'enc', {
                        encId: req.encId,
                        fingerprint: req.fingerprint
                    });
                    console.log(`  ✅ 激活签名: ${req.id} (${req.encId.substring(0, 12)}...)`);
                }

                await api('POST', '/internal/signed', { id: req.id, token, activationCode });
            } catch (e) {
                console.error(`  ❌ 签名失败 ${req.id}:`, e.message);
            }
        }
    } catch (e) {
        console.error('[轮询异常]', e.message);
    }
}

// ====== 完整性守护 ======
let EXPECTED_HASHES = {};
const INTEGRITY_MANIFEST = '/app/backup/.integrity_manifest.json';

function loadManifest() {
    try {
        if (fs.existsSync(INTEGRITY_MANIFEST)) {
            EXPECTED_HASHES = JSON.parse(fs.readFileSync(INTEGRITY_MANIFEST, 'utf8'));
        }
    } catch (e) {}
}

function saveManifest() {
    fs.writeFileSync(INTEGRITY_MANIFEST, JSON.stringify(EXPECTED_HASHES, null, 2));
}

async function runIntegrityCheck() {
    try {
        const res = await api('GET', '/internal/signed?list=true');
        if (!res.files) return;

        const serverFiles = res.files;
        let tampered = [], missing = [];

        // 检查篡改
        for (const f of serverFiles) {
            if (EXPECTED_HASHES[f.name]) {
                const full = await api('GET', '/internal/signed/' + f.name);
                if (!full.content) continue;
                const actualHash = crypto.createHash('sha256').update(full.content).digest('hex');
                if (EXPECTED_HASHES[f.name] !== actualHash) {
                    tampered.push(f.name);
                }
            }
        }

        // 检查缺失
        for (const name of Object.keys(EXPECTED_HASHES)) {
            if (!serverFiles.find(f => f.name === name)) {
                missing.push(name);
            }
        }

        if (tampered.length > 0) console.log(`  🔴 检测到篡改: ${tampered.join(', ')}`);
        if (missing.length > 0) console.log(`  🟡 检测到缺失: ${missing.join(', ')}`);

        // 恢复
        const allToFix = [...new Set([...tampered, ...missing])];
        for (const name of allToFix) {
            const backupPath = path.join(BACKUP_DIR, name);
            if (fs.existsSync(backupPath)) {
                const content = fs.readFileSync(backupPath, 'utf8');
                await api('POST', '/internal/signed/' + name, { content });
                console.log(`  ✅ 已修复: ${name}`);
            }
        }

    } catch (e) {
        console.error('[完整性检查异常]', e.message);
    }
}

// 备份服务器上所有已签名文件到本地
async function backupSignedFiles() {
    try {
        const res = await api('GET', '/internal/signed?list=true');
        if (!res.files) return;

        const newHashes = {};
        for (const f of res.files) {
            try {
                const full = await api('GET', '/internal/signed/' + f.name);
                if (!full.content) continue;
                fs.writeFileSync(path.join(BACKUP_DIR, f.name), full.content);
                newHashes[f.name] = crypto.createHash('sha256').update(full.content).digest('hex');
            } catch (e) {}
        }

        const oldCount = Object.keys(EXPECTED_HASHES).length;
        EXPECTED_HASHES = newHashes;
        saveManifest();
        console.log(`  📦 备份完成: ${res.files.length} 个文件 (上次 ${oldCount})`);
    } catch (e) {
        console.error('[备份异常]', e.message);
    }
}

// ====== 主循环 ======
loadManifest();

console.log('=== OSC 签名服务启动 ===');
console.log('云端地址:', CLOUD_URL);
console.log('轮询间隔:', POLL_INTERVAL / 1000, '秒');
console.log('完整性检查间隔:', INTEGRITY_INTERVAL / 1000, '秒');
console.log('试用天数:', TRIAL_DAYS);

pollSignRequests();
setInterval(pollSignRequests, POLL_INTERVAL);

backupSignedFiles();
setInterval(backupSignedFiles, INTEGRITY_INTERVAL * 2);

setInterval(runIntegrityCheck, INTEGRITY_INTERVAL);