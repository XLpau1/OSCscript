const crypto = require('crypto');
const path = require('path');
const fs = require('fs');

const oscshield = (() => {
    const candidates = [
        path.join(__dirname, 'oscshield.node'),
        path.join(__dirname, '..', 'native', 'build', 'Release', 'oscshield.node'),
    ];
    for (const p of candidates) {
        try { return require(p); } catch (e) {}
    }
    console.error('[FATAL] oscshield.node 未找到，应用无法启动');
    process.exit(1);
})();

function encryptData(data, key) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    let encrypted = cipher.update(JSON.stringify(data), 'utf8', 'hex');
    encrypted += cipher.final('hex');
    const authTag = cipher.getAuthTag().toString('hex');
    return { iv: iv.toString('hex'), authTag, ciphertext: encrypted };
}

function decryptData(encryptedObj, key) {
    const iv = Buffer.from(encryptedObj.iv, 'hex');
    const authTag = Buffer.from(encryptedObj.authTag, 'hex');
    const ciphertext = Buffer.from(encryptedObj.ciphertext, 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    let decrypted = decipher.update(ciphertext, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return JSON.parse(decrypted);
}

function verifySignature(data, signature) {
    if (Buffer.isBuffer(data)) {
        return oscshield.verifySignatureHex(data.toString('hex'), signature);
    }
    const dataStr = JSON.stringify(data);
    return oscshield.verifySignature(dataStr, signature);
}

function signData(data, privateKey) {
    const sign = crypto.createSign('SHA256');
    sign.update(JSON.stringify(data));
    sign.end();
    return sign.sign(privateKey, 'base64');
}

function deriveKeyFromPassword(password, salt, edition = 'free') {
    if (edition === 'pro') {
        return Buffer.from(oscshield.deriveKeyPro(password, salt), 'hex');
    }
    return Buffer.from(oscshield.deriveKeyFree(password, salt || ''), 'hex');
}

function deriveEncKey(perEncSalt) {
    return Buffer.from(oscshield.deriveEncKey(perEncSalt), 'hex');
}

function getLegacyEncKey() {
    return Buffer.from(oscshield.getLegacyEncKey(), 'hex');
}

function hashSHA256(data) {
    return oscshield.hashSHA256(data);
}

function generateUUID() {
    return crypto.randomUUID();
}

function encryptWithPublicKey(data, publicKey) {
    const pk = publicKey || oscshield.getPublicKey();
    const aesKey = crypto.randomBytes(32);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
    let encrypted = cipher.update(JSON.stringify(data), 'utf8', 'hex');
    encrypted += cipher.final('hex');
    const authTag = cipher.getAuthTag().toString('hex');

    const encryptedKey = crypto.publicEncrypt(
        { key: pk, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING },
        aesKey
    );

    return {
        version: '2.0',
        algorithm: 'rsa-oaep+aes-256-gcm',
        encryptedKey: encryptedKey.toString('base64'),
        iv: iv.toString('hex'),
        authTag,
        ciphertext: encrypted
    };
}

function decryptWithPrivateKey(encryptedObj, privateKey) {
    const aesKey = crypto.privateDecrypt(
        { key: privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING },
        Buffer.from(encryptedObj.encryptedKey, 'base64')
    );

    const iv = Buffer.from(encryptedObj.iv, 'hex');
    const authTag = Buffer.from(encryptedObj.authTag, 'hex');
    const ciphertext = Buffer.from(encryptedObj.ciphertext, 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey, iv);
    decipher.setAuthTag(authTag);
    let decrypted = decipher.update(ciphertext, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return JSON.parse(decrypted);
}

module.exports = {
    encryptData,
    decryptData,
    verifySignature,
    signData,
    deriveKeyFromPassword,
    deriveEncKey,
    getLegacyEncKey,
    hashSHA256,
    generateUUID,
    encryptWithPublicKey,
    decryptWithPrivateKey
};