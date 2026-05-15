#include "shared.h"
#include <openssl/sha.h>
#include <string>
#include <ctime>

Napi::Value VerifyTrialToken(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    std::string token = info[0].As<Napi::String>().Utf8Value();
    std::string fingerprint = info[1].As<Napi::String>().Utf8Value();

    uint64_t expiresAt = 0;
    bool valid = verifyTrialToken(token, fingerprint, expiresAt);

    Napi::Object result = Napi::Object::New(env);
    result.Set("valid", Napi::Boolean::New(env, valid));

    if (valid) {
        result.Set("expiresAt", Napi::Number::New(env, (double)expiresAt));

        // 也验证是否过期
        uint64_t now = (uint64_t)std::time(nullptr);
        result.Set("expired", Napi::Boolean::New(env, now >= expiresAt));
        result.Set("now", Napi::Number::New(env, (double)now));
    }

    return result;
}

Napi::Value GetTrialRequestPayload(const Napi::CallbackInfo& info) {
    // 构建发往服务端的试用请求 payload
    Napi::Env env = info.Env();
    std::string fingerprint = info[0].As<Napi::String>().Utf8Value();

    uint64_t now = (uint64_t)std::time(nullptr);

    Napi::Object result = Napi::Object::New(env);
    result.Set("fingerprint", Napi::String::New(env, fingerprint));
    result.Set("timestamp", Napi::Number::New(env, (double)now));

    // 对 payload 签名，服务端可以验证请求来自真正的 oscshield.node
    std::string payloadStr = fingerprint + ":" + std::to_string(now);
    unsigned char hash[SHA256_DIGEST_LENGTH];
    SHA256((const unsigned char*)payloadStr.data(), payloadStr.length(), hash);
    result.Set("requestHash", Napi::String::New(env, bytesToHex(hash, SHA256_DIGEST_LENGTH)));

    return result;
}

Napi::Object InitTrial(Napi::Env env, Napi::Object exports) {
    exports.Set("verifyTrialToken",
        Napi::Function::New(env, VerifyTrialToken));
    exports.Set("getTrialRequestPayload",
        Napi::Function::New(env, GetTrialRequestPayload));
    return exports;
}