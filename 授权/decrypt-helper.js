const fs = require('fs');
const crypto = require('crypto');

const itemPath = process.argv[2];
const keyPath = process.argv[3];
const displayPath = process.argv[4];
const typePath = process.argv[5];
const rawPath = process.argv[6];

const FIXED_AES_KEY = Buffer.from('XLpaulKeyForOSC_2026_32bytesHero');
const CONFIG_SALT = 'OSCscript_ConfigSalt_2026';

function saveResult(displayContent, contentType, rawData) {
    fs.writeFileSync(displayPath, displayContent);
    fs.writeFileSync(typePath, contentType);
    fs.writeFileSync(rawPath, rawData ? JSON.stringify(rawData, null, 2) : '');
}

function tryDecodeActivationCode(raw) {
    const trimmed = raw.trim();
    const codeRegex = /^(ENC|APP|OSC)-[A-Za-z0-9\-_]+$/g;

    let code = trimmed;
    if (codeRegex.test(code)) {
        code = code.replace(/^(ENC|APP|OSC)-/g, '').replace(/-/g, '');
    }

    const parts = code.split('-');
    if (parts.length >= 2) {
        code = parts.join('');
    }

    let decoded = null;
    try {
        const buf = Buffer.from(code.replace(/-/g, ''), 'base64url');
        const json = JSON.parse(buf.toString('utf8'));
        if (json.d) {
            const inner = JSON.parse(json.d);
            decoded = { d: inner, s: json.s };
        } else {
            decoded = json;
        }
    } catch (e1) {
        try {
            const buf = Buffer.from(code.replace(/-/g, ''), 'base64');
            const json = JSON.parse(buf.toString('utf8'));
            if (json.d) {
                const inner = JSON.parse(json.d);
                decoded = { d: inner, s: json.s };
            } else {
                decoded = json;
            }
        } catch (e2) {
            return null;
        }
    }
    return decoded;
}

function formatActivationCodeDisplay(decoded) {
    let display = '';
    display += '═══════════════════════════════════════════════════════════════\n';
    display += '               OSCscript 激活码解析\n';
    display += '═══════════════════════════════════════════════════════════════\n\n';

    if (decoded.d) {
        const d = decoded.d;
        display += '📋 激活码类型: ' + (d.type || '未知') + '\n';
        if (d.id) display += '🔢 ID: ' + d.id + '\n';
        if (d.fp) display += '🔑 指纹前缀: ' + d.fp + '\n';
        if (d.ts) {
            try {
                let ts = d.ts;
                if (typeof ts === 'string' && ts.length >= 14) {
                    ts = ts.substring(0, 14);
                }
                display += '📅 时间戳: ' + ts + '\n';
            } catch (e) {}
        }
        if (d.at) display += '📦 授权类型: ' + d.at + '\n';
        display += '\n🔏 签名: ' + (decoded.s ? decoded.s.substring(0, 20) + '...' : '无') + '\n';
        display += '\n📋 完整数据:\n';
        display += JSON.stringify(decoded, null, 2) + '\n';
    } else {
        display += '📋 原始数据:\n';
        display += JSON.stringify(decoded, null, 2) + '\n';
    }

    display += '\n═══════════════════════════════════════════════════════════════\n';
    return display;
}

function decryptRSAOAEPFile(encrypted, privateKey) {
    let aesKey;
    try {
        aesKey = crypto.privateDecrypt(
            { key: privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING },
            Buffer.from(encrypted.encryptedKey, 'base64')
        );
    } catch (e) {
        const msg = e.message || String(e);
        if (msg.includes('oaep') || msg.includes('decoding error') || msg.includes('02000079')) {
            throw new Error('RSA 解密失败：密钥不匹配\n\n该文件是由旧版本 OSCscript 导出的（使用了不同的加密密钥）。\n请在新版本中重新导出，然后再次解密。\n\n技术细节: ' + msg);
        }
        throw e;
    }

    const iv = Buffer.from(encrypted.iv, 'hex');
    const authTag = Buffer.from(encrypted.authTag, 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey, iv);
    decipher.setAuthTag(authTag);

    let decrypted = decipher.update(encrypted.ciphertext, 'hex', 'utf8');
    decrypted += decipher.final('utf8');

    const parsed = JSON.parse(decrypted);

    const isLog = parsed.exportTime || parsed.status || parsed.errors;

    let displayContent = '';
    displayContent += '═══════════════════════════════════════════════════════════════\n';
    if (isLog) {
        displayContent += '                   OSCscript 日志文件\n';
    } else {
        displayContent += '               OSCscript 授权导出文件\n';
    }
    displayContent += '═══════════════════════════════════════════════════════════════\n\n';

    displayContent += '📋 算法: RSA-OAEP + AES-256-GCM (v2.0)\n';

    if (isLog) {
        if (parsed.exportTime) displayContent += '📅 导出时间: ' + parsed.exportTime + '\n';
        if (parsed.version) displayContent += '📦 版本: ' + parsed.version + '\n';
    }

    if (parsed.system) {
        const sys = parsed.system;
        displayContent += '\n───────────────────────────────────────────────────────────────────\n';
        displayContent += '💻 系统信息\n';
        displayContent += '───────────────────────────────────────────────────────────────────\n';
        if (sys.platform) displayContent += '  • 平台: ' + sys.platform + '\n';
        if (sys.hostname) displayContent += '  • 主机: ' + sys.hostname + '\n';
        if (sys.machineModel) displayContent += '  • 机型: ' + sys.machineModel + '\n';
        if (sys.cpuType) displayContent += '  • CPU: ' + sys.cpuType + '\n';
        if (sys.serialNumber) displayContent += '  • 序列号: ' + sys.serialNumber + '\n';
        if (sys.machineId) displayContent += '  • 机器ID: ' + sys.machineId + '\n';
        if (sys.fingerprint) displayContent += '  • 指纹: ' + sys.fingerprint + '\n';
        if (sys.systemVersion) displayContent += '  • 系统: ' + sys.systemVersion + '\n';
        if (sys.totalMemory) displayContent += '  • 内存: ' + sys.totalMemory + '\n';
        if (sys.diskSize) displayContent += '  • 硬盘: ' + sys.diskSize + '\n';
    }

    if (isLog) {
        if (parsed.status) {
            const stat = parsed.status;
            displayContent += '\n───────────────────────────────────────────────────────────────────\n';
            displayContent += '📊 运行状态\n';
            displayContent += '───────────────────────────────────────────────────────────────────\n';
            displayContent += '  • 服务: ' + (stat.running ? '✅ 运行中' : '⛔ 已停止') + '\n';
            if (stat.config) displayContent += '  • 配置: ' + stat.config + '\n';
            if (stat.mode) displayContent += '  • 模式: ' + stat.mode + '\n';
            displayContent += '  • QLab: ' + (stat.qlabConnected ? '✅ 已连接' : '❌ 未连接') + '\n';
            if (stat.workspace) displayContent += '  • 工作区: ' + stat.workspace + '\n';
            if (stat.deviceCount !== undefined) displayContent += '  • 设备数: ' + stat.deviceCount + '\n';
        }
        if (parsed.authorization) {
            const auth = parsed.authorization;
            displayContent += '\n───────────────────────────────────────────────────────────────────\n';
            displayContent += '🔑 授权信息\n';
            displayContent += '───────────────────────────────────────────────────────────────────\n';
            if (auth.level) displayContent += '  • 等级: ' + auth.level.toUpperCase() + '\n';
            displayContent += '  • 应用授权: ' + (auth.hasAppAuth ? '✅ ' + (auth.appAuthType?.toUpperCase() || '是') : '❌ 否') + '\n';
            displayContent += '  • ENC激活: ' + (auth.hasActivatedEnc ? '✅ 是' : '❌ 否') + '\n';
            displayContent += '  • 试用期: ' + (auth.trialActive ? '✅ 有效' : '❌ 过期') + '\n';
        }
        if (parsed.errors !== undefined) {
            displayContent += '\n───────────────────────────────────────────────────────────────────\n';
            displayContent += '🐛 错误日志\n';
            displayContent += '───────────────────────────────────────────────────────────────────\n';
            if (parsed.errors.length > 0) {
                displayContent += '  共 ' + parsed.errors.length + ' 条记录\n';
                parsed.errors.forEach((err, idx) => {
                    let decoded = err;
                    try {
                        const buf = Buffer.from(err, 'base64');
                        decoded = buf.toString('utf8').trim();
                    } catch (e) {}
                    displayContent += '  ' + (idx + 1) + '. ' + decoded + '\n';
                });
            } else {
                displayContent += '  ✅ 无错误记录\n';
            }
        }
    } else {
        if (parsed.license) {
            displayContent += '\n🔑 授权: ' + JSON.stringify(parsed.license) + '\n';
        }
        if (parsed.enc) {
            displayContent += '\n⭐ ENC ID: ' + parsed.enc.encId + '\n';
            displayContent += '📝 标题: ' + (parsed.enc.title || '无') + '\n';
        }
    }

    displayContent += '\n───────────────────────────────────────────────────────────────────\n';
    displayContent += '📋 完整数据\n';
    displayContent += '───────────────────────────────────────────────────────────────────\n';
    displayContent += JSON.stringify(parsed, null, 2);

    displayContent += '\n\n═══════════════════════════════════════════════════════════════\n';

    const contentType = isLog ? 'log' : 'auth_export';
    return { displayContent, rawData: parsed, contentType };
}

function decryptENCFile(encrypted, privateKey) {
    const iv = Buffer.from(encrypted.iv, 'hex');
    const authTag = Buffer.from(encrypted.authTag, 'hex');
    const ciphertext = encrypted.ciphertext;

    const key = crypto.scryptSync(
        FIXED_AES_KEY.toString('hex'),
        CONFIG_SALT,
        32,
        { N: 16384, r: 8, p: 1 }
    );

    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);

    let decrypted = decipher.update(ciphertext, 'hex', 'utf8');
    decrypted += decipher.final('utf8');

    const parsed = JSON.parse(decrypted);

    let signatureValid = false;
    if (privateKey && encrypted.signature) {
        try {
            const pubKey = crypto.createPublicKey(privateKey);
            const verify = crypto.createVerify('SHA256');
            const verifyObj = { ...encrypted };
            delete verifyObj.signature;
            verify.update(JSON.stringify(verifyObj));
            verify.end();
            signatureValid = verify.verify(pubKey, encrypted.signature, 'base64');
        } catch (e) {}
    }

    let displayContent = '';
    displayContent += '═══════════════════════════════════════════════════════════════\n';
    displayContent += '               OSCscript ENC 配置文件\n';
    displayContent += '═══════════════════════════════════════════════════════════════\n\n';

    displayContent += '📋 版本: ' + (encrypted.version || '1.0') + '\n';
    displayContent += '🔢 ENC ID: ' + (encrypted.encId || parsed.encId || '无') + '\n';
    displayContent += '📝 名称: ' + (encrypted.title || parsed.title || '无') + '\n';
    displayContent += '📦 版本类型: ' + (encrypted.edition || parsed.edition || '未知') + '\n';
    displayContent += '📌 预装版: ' + (encrypted.isPreBundled ? '是' : '否') + '\n';
    displayContent += '🎁 含试用: ' + (encrypted.trialIncluded ? '是' : '否') + '\n';
    displayContent += '🔏 签名验证: ' + (signatureValid ? '✅ 有效' : (encrypted.signature ? '❌ 无效' : '⚠️ 无签名')) + '\n';

    displayContent += '\n───────────────────────────────────────────────────────────────────\n';
    displayContent += '📦 加密数据内容\n';
    displayContent += '───────────────────────────────────────────────────────────────────\n';
    if (parsed.encId) displayContent += '  • ENC ID: ' + parsed.encId + '\n';
    if (parsed.title) displayContent += '  • 名称: ' + parsed.title + '\n';
    if (parsed.edition) displayContent += '  • 版本: ' + parsed.edition + '\n';
    if (parsed.fingerprint) displayContent += '  • 指纹: ' + parsed.fingerprint + '\n';
    if (parsed.timestamp) displayContent += '  • 时间戳: ' + parsed.timestamp + '\n';
    if (parsed.safeTitle) displayContent += '  • 安全标识: ' + parsed.safeTitle + '\n';

    displayContent += '\n───────────────────────────────────────────────────────────────────\n';
    displayContent += '📋 完整明文数据\n';
    displayContent += '───────────────────────────────────────────────────────────────────\n';
    displayContent += JSON.stringify(parsed, null, 2);

    displayContent += '\n\n═══════════════════════════════════════════════════════════════\n';

    return { displayContent, rawData: parsed };
}

try {
    const rawInput = fs.readFileSync(itemPath, 'utf8').trim();

    let encrypted;
    try {
        encrypted = JSON.parse(rawInput);
        if (encrypted.info && encrypted.encrypted) {
            try { encrypted = JSON.parse(encrypted.info); } catch(e) {}
        }
    } catch (e) {
        const decoded = tryDecodeActivationCode(rawInput);
        if (decoded) {
            saveResult(formatActivationCodeDisplay(decoded), 'activation', decoded);
            process.exit(0);
        }
        saveResult('无法解析: 文件不是有效的 .osc、.enc 或激活码格式\n\n原始内容前100字符:\n' + rawInput.substring(0, 100), 'error', null);
        process.exit(0);
    }

    let privateKey = null;
    try { privateKey = fs.readFileSync(keyPath, 'utf8'); } catch (e) {}

    if (encrypted.algorithm === 'rsa-oaep+aes-256-gcm' && encrypted.encryptedKey) {
        if (!privateKey) {
            saveResult('解密失败: 未找到RSA私钥\n\n私钥路径: ' + keyPath + '\n\nRSA-OAEP格式需要私钥解密', 'error', encrypted);
            process.exit(0);
        }
        const result = decryptRSAOAEPFile(encrypted, privateKey);
        saveResult(result.displayContent, result.contentType, result.rawData);
        process.exit(0);
    }

    if (encrypted.ciphertext && encrypted.algorithm === 'aes-256-gcm') {
        const result = decryptENCFile(encrypted, privateKey);
        saveResult(result.displayContent, 'enc_config', result.rawData);
        process.exit(0);
    }

    if (!encrypted.data || !encrypted.key || !encrypted.iv || !encrypted.authTag) {
        const decoded = tryDecodeActivationCode(rawInput);
        if (decoded) {
            saveResult(formatActivationCodeDisplay(decoded), 'activation', decoded);
            process.exit(0);
        }
        saveResult('文件格式不匹配\n\n文件包含字段: ' + Object.keys(encrypted).join(', ') + '\n需要: data+key+iv+authTag (.osc) 或 ciphertext+iv+authTag (.enc) 或 激活码', 'error', encrypted);
        process.exit(0);
    }

    if (!privateKey) {
        saveResult('解密失败: 未找到私钥文件\n\n私钥路径: ' + keyPath, 'error', encrypted);
        process.exit(0);
    }

    let decryptedKey;
    try {
        decryptedKey = crypto.privateDecrypt(privateKey, Buffer.from(encrypted.key, 'base64'));
    } catch (e) {
        const msg = e.message || String(e);
        if (msg.includes('oaep') || msg.includes('decoding error') || msg.includes('02000079')) {
            saveResult('RSA 解密失败：密钥不匹配\n\n该文件是由旧版本 OSCscript 导出的（使用了不同的加密密钥）。\n请在新版本中重新导出，然后再次解密。\n\n技术细节: ' + msg, 'error', encrypted);
            process.exit(0);
        }
        throw e;
    }
    const iv = Buffer.from(encrypted.iv, 'base64');
    const authTag = Buffer.from(encrypted.authTag, 'base64');

    const decipher = crypto.createDecipheriv('aes-256-gcm', decryptedKey, iv);
    decipher.setAuthTag(authTag);

    let decrypted = decipher.update(encrypted.data, 'base64', 'utf8');
    decrypted += decipher.final('utf8');

    const parsed = JSON.parse(decrypted);

    const isLog = parsed.exportTime || parsed.system || parsed.errors;

    let displayContent = '';

    if (isLog) {
        displayContent += '═══════════════════════════════════════════════════════════════\n';
        displayContent += '                   OSCscript 日志文件\n';
        displayContent += '═══════════════════════════════════════════════════════════════\n\n';

        if (parsed.exportTime) displayContent += '📅 导出时间: ' + parsed.exportTime + '\n';
        if (parsed.version) displayContent += '📦 版本: ' + parsed.version + '\n';
        displayContent += '\n───────────────────────────────────────────────────────────────────\n';
        displayContent += '💻 系统信息\n';
        displayContent += '───────────────────────────────────────────────────────────────────\n';
        if (parsed.system) {
            let sys = parsed.system;
            if (sys.platform) displayContent += '  • 平台: ' + sys.platform + '\n';
            if (sys.hostname) displayContent += '  • 主机: ' + sys.hostname + '\n';
            if (sys.machineModel) displayContent += '  • 机型: ' + sys.machineModel + '\n';
            if (sys.cpuType) displayContent += '  • CPU: ' + sys.cpuType + '\n';
            if (sys.serialNumber) displayContent += '  • 序列号: ' + sys.serialNumber + '\n';
            if (sys.machineId) displayContent += '  • 机器ID: ' + sys.machineId + '\n';
            if (sys.fingerprint) displayContent += '  • 指纹: ' + sys.fingerprint + '\n';
            if (sys.systemVersion) displayContent += '  • 系统: ' + sys.systemVersion + '\n';
            if (sys.diskSize) displayContent += '  • 磁盘: ' + sys.diskSize + '\n';
        }
        displayContent += '\n───────────────────────────────────────────────────────────────────\n';
        displayContent += '📊 运行状态\n';
        displayContent += '───────────────────────────────────────────────────────────────────\n';
        if (parsed.status) {
            let stat = parsed.status;
            displayContent += '  • 服务: ' + (stat.running ? '✅ 运行中' : '⛔ 已停止') + '\n';
            if (stat.config) displayContent += '  • 配置: ' + stat.config + '\n';
            if (stat.mode) displayContent += '  • 模式: ' + stat.mode + '\n';
            displayContent += '  • QLab: ' + (stat.qlabConnected ? '✅ 已连接' : '❌ 未连接') + '\n';
            if (stat.workspace) displayContent += '  • 工作区: ' + stat.workspace + '\n';
            if (stat.deviceCount !== undefined) displayContent += '  • 设备数: ' + stat.deviceCount + '\n';
        }
        displayContent += '\n───────────────────────────────────────────────────────────────────\n';
        displayContent += '🔑 授权信息\n';
        displayContent += '───────────────────────────────────────────────────────────────────\n';
        if (parsed.authorization) {
            let auth = parsed.authorization;
            if (auth.level) displayContent += '  • 等级: ' + auth.level.toUpperCase() + '\n';
            displayContent += '  • 应用授权: ' + (auth.hasAppAuth ? '✅ ' + (auth.appAuthType?.toUpperCase() || '是') : '❌ 否') + '\n';
            displayContent += '  • ENC激活: ' + (auth.hasActivatedEnc ? '✅ 是' : '❌ 否') + '\n';
            displayContent += '  • 试用期: ' + (auth.trialActive ? '✅ 有效' : '❌ 过期') + '\n';
        }
        displayContent += '\n───────────────────────────────────────────────────────────────────\n';
        displayContent += '🐛 错误日志\n';
        displayContent += '───────────────────────────────────────────────────────────────────\n';
        if (parsed.errors && parsed.errors.length > 0) {
            displayContent += '  共 ' + parsed.errors.length + ' 条记录\n';
            parsed.errors.forEach((err, idx) => {
                displayContent += '  ' + (idx + 1) + '. ' + err + '\n';
            });
        } else {
            displayContent += '  ✅ 无错误记录\n';
        }
        displayContent += '\n═══════════════════════════════════════════════════════════════\n';
    } else {
        displayContent += '═══════════════════════════════════════════════════════════════\n';
        displayContent += '                  OSCscript 授权信息\n';
        displayContent += '═══════════════════════════════════════════════════════════════\n\n';

        if (parsed.encId) displayContent += '🔢 ENC ID: ' + parsed.encId + '\n';
        if (parsed.encName) displayContent += '📝 名称: ' + parsed.encName + '\n';
        if (parsed.machineModel) displayContent += '💻 机型: ' + parsed.machineModel + '\n';
        if (parsed.cpuType) displayContent += '💻 CPU: ' + parsed.cpuType + '\n';
        if (parsed.serialNumber) displayContent += '💻 序列号: ' + parsed.serialNumber + '\n';
        if (parsed.machineId) displayContent += '💻 机器ID: ' + parsed.machineId + '\n';
        if (parsed.fingerprint) displayContent += '💻 指纹: ' + parsed.fingerprint + '\n';
        if (parsed.systemVersion) displayContent += '💻 系统: ' + parsed.systemVersion + '\n';
        displayContent += '\n═══════════════════════════════════════════════════════════════\n';
    }

    displayContent += '\n📄 原始数据:\n';
    displayContent += JSON.stringify(parsed, null, 2);

    saveResult(displayContent, isLog ? 'log' : 'auth', parsed);
} catch(e) {
    saveResult('解密失败: ' + e.message + '\n\n' + e.stack, 'error', null);
}