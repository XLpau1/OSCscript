const path = require('path');
const os = require('os');
const fs = require('fs');

const oscshield = (() => {
    const candidates = [
        path.join(__dirname, '..', 'shared', 'oscshield.node'),
        path.join(__dirname, '..', 'native', 'build', 'Release', 'oscshield.node'),
    ];
    for (const p of candidates) {
        try { return require(p); } catch (e) {}
    }
    console.error('[FATAL] oscshield.node 未找到');
    process.exit(1);
})();

const OSC_DIR = path.join(os.homedir(), 'Library', 'Application Support', 'oscscript');
const TRIAL_PATH = path.join(OSC_DIR, 'spotlight_trial.db');
const SERVER_CONFIG_PATH = path.join(OSC_DIR, 'server_config.json');

// ====== 服务端验证桩 (第八项) ======
// 当服务端搭建好后，只需修改 SERVER_URL 即可启用服务端验证
let SERVER_URL = null;

function loadServerConfig() {
    try {
        if (fs.existsSync(SERVER_CONFIG_PATH)) {
            const config = JSON.parse(fs.readFileSync(SERVER_CONFIG_PATH, 'utf8'));
            if (config.serverUrl && config.serverUrl.length > 0) {
                SERVER_URL = config.serverUrl;
                console.log('[TrialManager] 服务端已配置:', SERVER_URL);
            }
        }
    } catch (e) {
        console.warn('[TrialManager] 读取服务端配置失败:', e.message);
    }
}

function setServerUrl(url) {
    SERVER_URL = url;
    const config = { serverUrl: url, updatedAt: Date.now() };
    const dir = path.dirname(SERVER_CONFIG_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(SERVER_CONFIG_PATH, JSON.stringify(config, null, 2));
}

function getServerUrl() {
    return SERVER_URL;
}

// 启动时加载服务端配置
loadServerConfig();

(function migrateData() {
    if (!fs.existsSync(OSC_DIR)) {
        fs.mkdirSync(OSC_DIR, { recursive: true });
    }
})();

class TrialManager {
    constructor(storagePath = TRIAL_PATH) {
        this.storagePath = storagePath;
        this.tokenData = this._load();
    }

    _load() {
        if (!fs.existsSync(this.storagePath)) return null;
        try {
            const raw = fs.readFileSync(this.storagePath, 'utf8');
            return JSON.parse(raw);
        } catch (e) {
            return null;
        }
    }

    _save() {
        const dir = path.dirname(this.storagePath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(this.storagePath, JSON.stringify(this.tokenData, null, 2));
    }

    // 激活试用 — 必须由服务端签发的 token
    activateTrial(serverToken) {
        const fingerprint = oscshield.getHardwareFingerprint();
        const result = oscshield.verifyTrialToken(serverToken, fingerprint);

        if (!result.valid) return { ok: false, error: 'TOKEN_INVALID' };
        if (result.expired) return { ok: false, error: 'TRIAL_EXPIRED' };

        this.tokenData = {
            type: 'server_trial',
            token: serverToken,
            fingerprint: fingerprint,
            expiresAt: result.expiresAt,
            activatedAt: Date.now()
        };
        this._save();

        return {
            ok: true,
            expiresAt: result.expiresAt,
            remainingMs: (result.expiresAt * 1000) - Date.now()
        };
    }

    activateLocalTrial(days = 7) {
        const fingerprint = oscshield.getHardwareFingerprint();
        const expiresAt = Math.floor(Date.now() / 1000) + (days * 86400);

        this.tokenData = {
            type: 'local_trial',
            fingerprint: fingerprint,
            expiresAt: expiresAt,
            activatedAt: Date.now()
        };
        this._save();

        return {
            ok: true,
            expiresAt: expiresAt,
            remainingMs: (expiresAt * 1000) - Date.now()
        };
    }

    // 检查试用是否活跃
    isTrialActive() {
        if (!this.tokenData) return false;

        if (this.tokenData.type === 'local_trial') {
            if (!this.tokenData.fingerprint) return false;
            if (this.tokenData.expiresAt && (Date.now() / 1000) > this.tokenData.expiresAt) return false;

            const lastUsed = this.tokenData.lastUsed || 0;
            const now = Date.now();
            if (now < lastUsed) return false;

            this.tokenData.lastUsed = now;
            this._save();
            return true;
        }

        if (!this.tokenData || !this.tokenData.token) return false;

        const fingerprint = oscshield.getHardwareFingerprint();
        const result = oscshield.verifyTrialToken(this.tokenData.token, fingerprint);

        if (!result.valid) return false;
        if (result.expired) return false;

        // 防回退：上次使用日期不能超过今天
        const lastUsed = this.tokenData.lastUsed || 0;
        const now = Date.now();
        if (now < lastUsed) return false;

        this.tokenData.lastUsed = now;
        this._save();
        return true;
    }

    // 获取试用请求 payload（发生服务端）
    getTrialRequestInfo() {
        const fingerprint = oscshield.getHardwareFingerprint();
        return oscshield.getTrialRequestPayload(fingerprint);
    }

    getRemainingMs() {
        if (!this.tokenData || !this.tokenData.expiresAt) return 0;
        return Math.max(0, (this.tokenData.expiresAt * 1000) - Date.now());
    }

    getRemainingDays() {
        return Math.floor(this.getRemainingMs() / (1000 * 60 * 60 * 24));
    }

    getRemainingHours() {
        return Math.floor(this.getRemainingMs() / (1000 * 60 * 60));
    }

    getTrialInfo() {
        if (!this.tokenData) {
            return { isActive: false, remainingDays: 0, remainingHours: 0, expiresAt: null };
        }
        if (!this.tokenData.token && this.tokenData.type !== 'local_trial') {
            return { isActive: false, remainingDays: 0, remainingHours: 0, expiresAt: null };
        }

        return {
            isActive: this.isTrialActive(),
            remainingDays: this.getRemainingDays(),
            remainingHours: this.getRemainingHours(),
            expiresAt: this.tokenData.expiresAt,
            activatedAt: this.tokenData.activatedAt
        };
    }

    // 删除试用 → 退回到 free
    reset() {
        if (fs.existsSync(this.storagePath)) {
            fs.unlinkSync(this.storagePath);
        }
        this.tokenData = null;
    }
}

module.exports = {
    TrialManager,
    TRIAL_PATH,
    setServerUrl,
    getServerUrl
};