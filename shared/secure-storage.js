const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');

const oscshield = (() => {
    const osc = require('./load-oscshield')(__dirname);
    if (!osc) {
        console.error('[FATAL] oscshield.node 未找到，应用无法启动');
        process.exit(1);
    }
    return osc;
})();

const ACTIVATIONS_SALT = 'OSCscript_ActivationsSalt_2026';
const LICENSE_SALT = 'OSCscript_LicenseSalt_2026';
const TRIAL_SALT = 'OSCscript_TrialSalt_2026';

function getMachineFingerprint() {
    return oscshield.getHardwareFingerprint();
}

class SecureStorage {
    constructor(storagePath, storageType) {
        this.storagePath = storagePath;
        this.storageType = storageType;
        this.salt = this.getSalt();
    }

    getSalt() {
        switch (this.storageType) {
            case 'activations':
                return ACTIVATIONS_SALT;
            case 'license':
                return LICENSE_SALT;
            case 'trial':
                return TRIAL_SALT;
            default:
                return 'OSCscript_DefaultSalt_2026';
        }
    }

    deriveStorageKey(fingerprint) {
        return crypto.scryptSync(
            fingerprint + this.salt,
            this.salt,
            32,
            { N: 16384, r: 8, p: 1 }
        );
    }

    save(data) {
        const fingerprint = getMachineFingerprint();
        const content = JSON.stringify(data);
        const key = this.deriveStorageKey(fingerprint);

        const mac = crypto.createHmac('sha256', key)
            .update(content)
            .digest('hex');

        const secureData = {
            content,
            machineFingerprint: fingerprint,
            timestamp: Date.now(),
            mac
        };

        const dir = path.dirname(this.storagePath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        fs.writeFileSync(this.storagePath, JSON.stringify(secureData, null, 2));
        return true;
    }

    load() {
        if (!fs.existsSync(this.storagePath)) {
            return null;
        }

        const secureData = JSON.parse(fs.readFileSync(this.storagePath, 'utf8'));
        const currentFingerprint = getMachineFingerprint();

        if (secureData.machineFingerprint !== currentFingerprint) {
            throw new Error('AUTH_ERROR_MACHINE_MISMATCH');
        }

        const key = this.deriveStorageKey(currentFingerprint);
        const expectedMac = crypto.createHmac('sha256', key)
            .update(secureData.content)
            .digest('hex');

        if (secureData.mac !== expectedMac) {
            throw new Error('AUTH_ERROR_TAMPERED');
        }

        return JSON.parse(secureData.content);
    }

    exists() {
        return fs.existsSync(this.storagePath);
    }

    delete() {
        if (fs.existsSync(this.storagePath)) {
            fs.unlinkSync(this.storagePath);
        }
    }

    validate() {
        try {
            this.load();
            return { valid: true };
        } catch (e) {
            return { valid: false, error: e.message };
        }
    }
}

module.exports = {
    SecureStorage,
    getMachineFingerprint
};