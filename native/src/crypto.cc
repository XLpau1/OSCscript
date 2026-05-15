#include "shared.h"
#include <openssl/evp.h>
#include <openssl/rand.h>
#include <string>
#include <vector>

Napi::Value DecryptENC(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    std::string ctHex = info[0].As<Napi::String>().Utf8Value();
    std::string keyHex = info[1].As<Napi::String>().Utf8Value();
    std::string ivHex = info[2].As<Napi::String>().Utf8Value();
    std::string tagHex = info[3].As<Napi::String>().Utf8Value();

    size_t keyLen = keyHex.length()/2, ivLen = ivHex.length()/2;
    size_t tagLen = tagHex.length()/2, ctLen = ctHex.length()/2;

    std::vector<unsigned char> key(keyLen), iv(ivLen), tag(tagLen), ct(ctLen);
    hexToBytes(keyHex, key.data());
    hexToBytes(ivHex, iv.data());
    hexToBytes(tagHex, tag.data());
    hexToBytes(ctHex, ct.data());

    lockMemory(key.data(), keyLen);

    EVP_CIPHER_CTX* ctx = EVP_CIPHER_CTX_new();
    EVP_DecryptInit_ex(ctx, EVP_aes_256_gcm(), nullptr, nullptr, nullptr);
    EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_SET_IVLEN, (int)ivLen, nullptr);
    EVP_DecryptInit_ex(ctx, nullptr, nullptr, key.data(), iv.data());

    std::vector<unsigned char> out(ctLen + 16);
    int len = 0, total = 0;
    EVP_DecryptUpdate(ctx, out.data(), &len, ct.data(), (int)ctLen);
    total = len;
    EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_SET_TAG, (int)tagLen, (void*)tag.data());
    int ret = EVP_DecryptFinal_ex(ctx, out.data() + len, &len);
    EVP_CIPHER_CTX_free(ctx);

    secureZeroMemory(key.data(), keyLen);
    unlockMemory(key.data(), keyLen);

    if (ret <= 0) {
        secureZeroMemory(out.data(), out.size());
        Napi::Error::New(env, "AES-GCM decrypt failed").ThrowAsJavaScriptException();
        return env.Null();
    }
    total += len;

    std::string result((char*)out.data(), (size_t)total);
    secureZeroMemory(out.data(), out.size());
    return Napi::String::New(env, result);
}

Napi::Value EncryptENC(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    std::string plaintext = info[0].As<Napi::String>().Utf8Value();
    std::string keyHex = info[1].As<Napi::String>().Utf8Value();

    size_t keyLen = keyHex.length()/2;
    std::vector<unsigned char> key(keyLen);
    hexToBytes(keyHex, key.data());

    unsigned char iv[12];
    RAND_bytes(iv, 12);

    EVP_CIPHER_CTX* ctx = EVP_CIPHER_CTX_new();
    EVP_EncryptInit_ex(ctx, EVP_aes_256_gcm(), nullptr, nullptr, nullptr);
    EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_SET_IVLEN, 12, nullptr);
    EVP_EncryptInit_ex(ctx, nullptr, nullptr, key.data(), iv);

    std::vector<unsigned char> ct(plaintext.size() + 16);
    int len = 0, total = 0;
    EVP_EncryptUpdate(ctx, ct.data(), &len,
                      (const unsigned char*)plaintext.data(), (int)plaintext.size());
    total = len;
    EVP_EncryptFinal_ex(ctx, ct.data() + len, &len);
    total += len;

    unsigned char tag[16];
    EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_GET_TAG, 16, tag);
    EVP_CIPHER_CTX_free(ctx);

    Napi::Object result = Napi::Object::New(env);
    result.Set("iv", Napi::String::New(env, bytesToHex(iv, 12)));
    result.Set("authTag", Napi::String::New(env, bytesToHex(tag, 16)));
    result.Set("ciphertext", Napi::String::New(env, bytesToHex(ct.data(), (size_t)total)));
    return result;
}

Napi::Value HashSHA256(const Napi::CallbackInfo& info) {
    return Napi::String::New(info.Env(), sha256Hex(info[0].As<Napi::String>().Utf8Value()));
}

Napi::Value VerifySignature(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    std::string dataStr = info[0].As<Napi::String>().Utf8Value();
    std::string signature = info[1].As<Napi::String>().Utf8Value();

    bool ok = verifyRsaSignature(
        (const unsigned char*)dataStr.data(), dataStr.length(), signature);
    return Napi::Boolean::New(env, ok);
}

Napi::Value VerifySignatureHex(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    std::string hexData = info[0].As<Napi::String>().Utf8Value();
    std::string signature = info[1].As<Napi::String>().Utf8Value();

    size_t dataLen = hexData.length() / 2;
    std::vector<unsigned char> data(dataLen);
    hexToBytes(hexData, data.data());

    bool ok = verifyRsaSignature(data.data(), dataLen, signature);
    return Napi::Boolean::New(env, ok);
}

Napi::Value DeriveKeyFree(const Napi::CallbackInfo& info) {
    // 旧 .enc 兼容 — scrypt(password, CONFIG_SALT)
    Napi::Env env = info.Env();
    std::string password = info[0].As<Napi::String>().Utf8Value();

    unsigned char key[32];
    EVP_PBE_scrypt(password.c_str(), password.length(),
                   CONFIG_SALT_BYTES, CONFIG_SALT_LEN,
                   16384, 8, 1, 0, key, 32);

    std::string result = bytesToHex(key, 32);
    secureZeroMemory(key, 32);
    return Napi::String::New(env, result);
}

Napi::Value DeriveKeyPro(const Napi::CallbackInfo& info) {
    // Pro 版兼容
    Napi::Env env = info.Env();
    std::string password = info[0].As<Napi::String>().Utf8Value();
    std::string salt = info[1].As<Napi::String>().Utf8Value();
    std::string combined = password +
        std::string((const char*)CONFIG_SALT_BYTES, CONFIG_SALT_LEN);

    unsigned char key[32];
    EVP_PBE_scrypt(combined.c_str(), combined.length(),
                   (const unsigned char*)salt.data(), salt.length(),
                   16384, 8, 1, 0, key, 32);

    std::string result = bytesToHex(key, 32);
    secureZeroMemory(key, 32);
    return Napi::String::New(env, result);
}

Napi::Value DeriveEncKeyForConfig(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    std::string perEncSalt = info[0].As<Napi::String>().Utf8Value();
    return Napi::String::New(env, deriveEncKey(perEncSalt));
}

Napi::Value GetLegacyEncKey(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    std::string rootKey = getRootKey();

    std::string hexPassword = bytesToHex((const unsigned char*)rootKey.data(), rootKey.length());

    unsigned char key[32];
    EVP_PBE_scrypt(hexPassword.c_str(), hexPassword.length(),
                   CONFIG_SALT_BYTES, CONFIG_SALT_LEN,
                   16384, 8, 1, 0, key, 32);

    secureZeroMemory((void*)rootKey.data(), rootKey.size());
    secureZeroMemory((void*)hexPassword.data(), hexPassword.size());

    std::string result = bytesToHex(key, 32);
    secureZeroMemory(key, 32);
    return Napi::String::New(env, result);
}

Napi::Value GetPublicKey(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    return Napi::String::New(env, buildPublicKey());
}

Napi::Object InitCrypto(Napi::Env env, Napi::Object exports) {
    exports.Set("decryptENC", Napi::Function::New(env, DecryptENC));
    exports.Set("encryptENC", Napi::Function::New(env, EncryptENC));
    exports.Set("hashSHA256", Napi::Function::New(env, HashSHA256));
    exports.Set("verifySignature", Napi::Function::New(env, VerifySignature));
    exports.Set("verifySignatureHex", Napi::Function::New(env, VerifySignatureHex));
    exports.Set("deriveKeyFree", Napi::Function::New(env, DeriveKeyFree));
    exports.Set("deriveKeyPro", Napi::Function::New(env, DeriveKeyPro));
    exports.Set("deriveEncKey", Napi::Function::New(env, DeriveEncKeyForConfig));
    exports.Set("getLegacyEncKey", Napi::Function::New(env, GetLegacyEncKey));
    exports.Set("getPublicKey", Napi::Function::New(env, GetPublicKey));
    return exports;
}