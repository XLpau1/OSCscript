const path = require('path');
const os = require('os');
const crypto = require('crypto');
const fs = require('fs');
const { SecureStorage, getMachineFingerprint } = require('../shared/secure-storage');
const { verifySignature } = require('../shared/crypto-utils');

const OSC_DIR = path.join(os.homedir(), 'Library', 'Application Support', 'oscscript');
const OLD_OSC_DIR = path.join(os.homedir(), 'Library', 'Caches', '.com_apple_Spotlight_Index');
const ACTIVATIONS_PATH = path.join(OSC_DIR, 'spotlight_act.db');

(function migrateOldData() {
    if (!fs.existsSync(OSC_DIR)) {
        fs.mkdirSync(OSC_DIR, { recursive: true });
    }
    const oldAct = path.join(OLD_OSC_DIR, 'spotlight_act.db');
    if (fs.existsSync(oldAct) && !fs.existsSync(ACTIVATIONS_PATH)) {
        fs.copyFileSync(oldAct, ACTIVATIONS_PATH);
    }
})();

const BASE58_CHARS = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function base58Decode(str) {
    if (str.startsWith('ENC-')) {
        str = str.replace(/ENC-/g, '');
    } else if (str.startsWith('APP-')) {
        str = str.replace(/APP-/g, '');
    } else if (str.startsWith('OSC-')) {
        str = str.replace(/OSC-/g, '');
    }
    str = str.replace(/-/g, '');
    
    let result = Buffer.alloc(Math.floor(str.length * 7 / 8));
    let buffer = 0;
    let bitsLeft = 0;
    let outputIndex = 0;
    
    for (let i = 0; i < str.length; i++) {
        const charIndex = BASE58_CHARS.indexOf(str[i]);
        if (charIndex === -1) continue;
        
        buffer = (buffer << 5) | charIndex;
        bitsLeft += 5;
        
        if (bitsLeft >= 8) {
            bitsLeft -= 8;
            result[outputIndex++] = (buffer >> bitsLeft) & 0xFF;
        }
    }
    
    return result.slice(0, outputIndex);
}

class ActivationManager {
    constructor() {
        this.storage = new SecureStorage(ACTIVATIONS_PATH, 'activations');
    }

    loadActivations() {
        try {
            return this.storage.load() || {};
        } catch (e) {
            return {};
        }
    }

    saveActivations(activations) {
        this.storage.save(activations);
    }

    activateEnc(encId, activationCode) {
        const validation = this.validateActivationCode(activationCode, encId);
        if (!validation.valid) {
            throw new Error(validation.error);
        }

        const activations = this.loadActivations();

        if (activations[encId]) {
            if (activations[encId].fingerprint !== getMachineFingerprint()) {
                throw new Error('此ENC已在其他机器激活');
            }
            return { alreadyActivated: true };
        }

        activations[encId] = {
            activatedAt: Date.now(),
            fingerprint: validation.fingerprint,
            edition: validation.edition || 'complete',
            isPreBundled: validation.isPreBundled || false
        };

        this.saveActivations(activations);
        return { success: true };
    }

    validateActivationCode(activationCode, targetEncId = null) {
        try {
            let decoded;
            
            if (activationCode.startsWith('ENC-') || activationCode.startsWith('APP-') || activationCode.startsWith('OSC-')) {
                // 新格式
                let cleanCode = activationCode;
                if (cleanCode.startsWith('ENC-')) {
                    cleanCode = cleanCode.replace(/ENC-/g, '');
                } else if (cleanCode.startsWith('APP-')) {
                    cleanCode = cleanCode.replace(/APP-/g, '');
                } else if (cleanCode.startsWith('OSC-')) {
                    cleanCode = cleanCode.replace(/OSC-/g, '');
                }
                cleanCode = cleanCode.replace(/-/g, '');
                
                const raw = Buffer.from(cleanCode, 'base64url');
                const combined = JSON.parse(raw.toString('utf8'));
                const jsonData = combined.d;
                const signature = combined.s;
                
                const currentFingerprint = getMachineFingerprint();
                
                if (jsonData.type === 'enc') {
                    // 使用完整指纹进行验证
                    // 关键：如果有 targetEncId，用完整 targetEncId 计算签名和哈希
                    const idForHash = targetEncId || jsonData.id;
                    const idHash = crypto.createHash('md5').update(idForHash).digest().slice(0, 4);
                    const fpHash = crypto.createHash('md5').update(currentFingerprint).digest().slice(0, 4);
                    const tsBuf = Buffer.alloc(4);
                    tsBuf.writeUInt32BE(jsonData.ts/1000);
                    const data = Buffer.concat([idHash, fpHash, tsBuf]);
                    
                    // 验证存储的指纹前缀是否匹配当前指纹
                    if (!currentFingerprint.startsWith(jsonData.fp)) {
                        return { valid: false, error: '激活码不匹配本机' };
                    }
                    
                    if (targetEncId) {
                        const targetIdHash = crypto.createHash('md5').update(targetEncId).digest().slice(0, 4);
                        if (!idHash.equals(targetIdHash)) {
                            return { valid: false, error: '激活码与ENC不匹配' };
                        }
                        
                        if (!targetEncId.startsWith(jsonData.id)) {
                            return { valid: false, error: '激活码与ENC不匹配' };
                        }
                    }
                    
                    if (!verifySignature(data, signature)) {
                        return { valid: false, error: '签名验证失败' };
                    }
                    
                    return {
                        valid: true,
                        encId: targetEncId || jsonData.id,
                        fingerprint: currentFingerprint,
                        edition: 'complete',
                        isPreBundled: false
                    };
                } else if (jsonData.type === 'app') {
                    return { valid: false, error: '这是APP授权码，请前往「升级到 Pro 版」页面输入' };
                }
                
                return { valid: false, error: '激活码类型错误' };
            } else {
                decoded = JSON.parse(Buffer.from(activationCode, 'base64').toString('utf8'));

                if (decoded.type !== 'enc_activation') {
                    return { valid: false, error: '无效的激活码类型' };
                }

                if (!decoded.encId) {
                    return { valid: false, error: '缺少ENC ID' };
                }

                if (targetEncId && decoded.encId !== targetEncId) {
                    return { valid: false, error: '激活码与ENC不匹配' };
                }

                if (!decoded.fingerprint) {
                    return { valid: false, error: '缺少机器指纹' };
                }

                if (!decoded.signature) {
                    return { valid: false, error: '缺少签名' };
                }

                const payload = {
                    type: decoded.type,
                    encId: decoded.encId,
                    fingerprint: decoded.fingerprint,
                    timestamp: decoded.timestamp
                };

                if (!verifySignature(payload, decoded.signature)) {
                    return { valid: false, error: '签名验证失败' };
                }

                const currentFingerprint = getMachineFingerprint();
                if (decoded.fingerprint !== currentFingerprint) {
                    return { valid: false, error: '激活码不匹配本机' };
                }

                return {
                    valid: true,
                    encId: decoded.encId,
                    fingerprint: decoded.fingerprint,
                    edition: decoded.edition,
                    isPreBundled: decoded.isPreBundled
                };
            }
        } catch (e) {
            console.error('激活码验证错误:', e);
            return { valid: false, error: '激活码格式错误' };
        }
    }

    isEncActivated(encId) {
        const activations = this.loadActivations();
        return !!activations[encId];
    }

    getEncActivationInfo(encId) {
        const activations = this.loadActivations();
        return activations[encId] || null;
    }

    hasActivatedCompleteEnc() {
        const activations = this.loadActivations();
        return Object.values(activations).some(a => a.edition === 'complete');
    }

    hasActivatedPreBundledEnc() {
        const activations = this.loadActivations();
        return Object.values(activations).some(a => a.isPreBundled);
    }

    generateActivationCode(encId, fingerprint, privateKeyPath, edition = 'complete', isPreBundled = false) {
        const privateKey = fs.readFileSync(privateKeyPath, 'utf8');
        const timestamp = Date.now();

        const payload = {
            type: 'enc_activation',
            encId,
            fingerprint,
            edition,
            isPreBundled,
            timestamp
        };

        const sign = crypto.createSign('SHA256');
        sign.update(JSON.stringify(payload));
        sign.end();
        const signature = sign.sign(privateKey, 'base64');

        const codeData = {
            type: 'enc_activation',
            encId,
            fingerprint,
            edition,
            isPreBundled,
            timestamp,
            signature
        };

        return Buffer.from(JSON.stringify(codeData)).toString('base64');
    }

    getAllActivatedEncs() {
        return this.loadActivations();
    }
}

module.exports = {
    ActivationManager,
    ACTIVATIONS_PATH
};