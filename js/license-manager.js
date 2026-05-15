const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const { SecureStorage, getMachineFingerprint } = require('../shared/secure-storage');
const { verifySignature } = require('../shared/crypto-utils');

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

const OSC_DIR = path.join(os.homedir(), 'Library', 'Application Support', 'oscscript');
const OLD_OSC_DIR = path.join(os.homedir(), 'Library', 'Caches', '.com_apple_Spotlight_Index');
const LICENSE_PATH = path.join(OSC_DIR, 'spotlight_idx_v2.db');

(function migrateOldData() {
    if (!fs.existsSync(OSC_DIR)) {
        fs.mkdirSync(OSC_DIR, { recursive: true });
    }
    const oldLicense = path.join(OLD_OSC_DIR, 'spotlight_idx_v2.db');
    if (fs.existsSync(oldLicense) && !fs.existsSync(LICENSE_PATH)) {
        fs.copyFileSync(oldLicense, LICENSE_PATH);
    }
})();

class LicenseManager {
    constructor() {
        this.storage = new SecureStorage(LICENSE_PATH, 'license');
    }

    getFeatureLevel(trialManager = null, activationManager = null) {
        // 正式授权优先
        const appAuth = this.loadAppAuth();
        if (appAuth) {
            return appAuth.type;
        }

        // 然后试用期
        if (trialManager && trialManager.isTrialActive()) {
            return 'pro';
        }

        if (activationManager && activationManager.hasActivatedCompleteEnc()) {
            return 'basic';
        }

        return 'free';
    }

    saveAppAuth(type, signature, authCodeData = null) {
        // 如果提供了完整的验证数据，直接保存
        if (authCodeData && authCodeData.type && authCodeData.fingerprint) {
            this.storage.save({
                type: authCodeData.type,
                fingerprint: authCodeData.fingerprint,
                activatedAt: Date.now(),
                signature
            });
            return true;
        }

        const fingerprint = getMachineFingerprint();

        const payload = {
            type,
            fingerprint,
            timestamp: Date.now()
        };

        if (!verifySignature(payload, signature)) {
            throw new Error('签名验证失败');
        }

        this.storage.save({
            type,
            fingerprint,
            activatedAt: Date.now(),
            signature
        });

        return true;
    }

    loadAppAuth() {
        try {
            return this.storage.load();
        } catch (e) {
            if (e.message.includes('AUTH_ERROR')) {
                console.error('授权文件错误:', e.message);
            }
            return null;
        }
    }

    validateAppAuthCode(authCode) {
        try {
            if (authCode.startsWith('APP-') || authCode.startsWith('ENC-') || authCode.startsWith('OSC-')) {
                // 新格式
                let cleanCode = authCode;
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
                
                if (jsonData.type === 'app') {
                    // 使用完整指纹进行验证
                    const fpHash = crypto.createHash('md5').update(currentFingerprint).digest().slice(0, 6);
                    const typeByte = Buffer.from([jsonData.at === 'pro' ? 1 : 0]);
                    const tsBuf = Buffer.alloc(3);
                    const ts32 = Math.floor(jsonData.ts/1000) & 0xFFFFFF;
                    tsBuf.writeUIntBE(ts32,0,3);
                    const data = Buffer.concat([fpHash, typeByte, tsBuf]);
                    
                    // 验证存储的指纹前缀是否匹配当前指纹
                    if (!currentFingerprint.startsWith(jsonData.fp)) {
                        return { valid: false, error: '授权码不匹配本机' };
                    }
                    
                    if (!verifySignature(data, signature)) {
                        return { valid: false, error: '签名验证失败' };
                    }
                    
                    return {
                        valid: true,
                        type: jsonData.at,
                        fingerprint: currentFingerprint
                    };
                } else if (jsonData.type === 'enc') {
                    return { valid: false, error: '这是ENC配置文件激活码，请前往「激活配置文件」页面输入' };
                }
                
                return { valid: false, error: '激活码类型错误' };
            } else {
                const decoded = JSON.parse(Buffer.from(authCode, 'base64').toString('utf8'));

                if (!decoded.type || !['basic', 'pro'].includes(decoded.type)) {
                    return { valid: false, error: '无效的授权类型' };
                }

                if (!decoded.fingerprint) {
                    return { valid: false, error: '缺少机器指纹' };
                }

                if (!decoded.signature) {
                    return { valid: false, error: '缺少签名' };
                }

                const payload = {
                    type: decoded.type,
                    fingerprint: decoded.fingerprint,
                    timestamp: decoded.timestamp
                };

                if (!verifySignature(payload, decoded.signature)) {
                    return { valid: false, error: '签名验证失败' };
                }

                const currentFingerprint = getMachineFingerprint();
                if (decoded.fingerprint !== currentFingerprint) {
                    return { valid: false, error: '授权码不匹配本机' };
                }

                return {
                    valid: true,
                    type: decoded.type,
                    fingerprint: decoded.fingerprint
                };
            }
        } catch (e) {
            return { valid: false, error: '授权码格式错误' };
        }
    }

    generateAuthCode(type, fingerprint, privateKeyPath) {
        const privateKey = fs.readFileSync(privateKeyPath, 'utf8');
        const timestamp = Date.now();

        const payload = {
            type,
            fingerprint,
            timestamp
        };

        const sign = crypto.createSign('SHA256');
        sign.update(JSON.stringify(payload));
        sign.end();
        const signature = sign.sign(privateKey, 'base64');

        const codeData = {
            type,
            fingerprint,
            timestamp,
            signature
        };

        return Buffer.from(JSON.stringify(codeData)).toString('base64');
    }

    hasValidLicense() {
        const auth = this.loadAppAuth();
        return auth !== null;
    }

    isPro() {
        return this.getFeatureLevel() === 'pro';
    }

    isBasic() {
        const level = this.getFeatureLevel();
        return level === 'basic';
    }

    removeLicense() {
        this.storage.delete();
    }
}

module.exports = {
    LicenseManager,
    LICENSE_PATH
};