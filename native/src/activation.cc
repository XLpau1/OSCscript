#include "shared.h"
#include <string>
#include <vector>
#include <cstring>

static std::vector<unsigned char> buildEncValidationData(
    const std::string& encId,
    const std::string& fingerprint,
    double ts) {

    std::string idMd5 = md5Hex(encId);
    std::string fpMd5 = md5Hex(fingerprint);

    unsigned char idHash[4], fpHash[4], tsBuf[4];
    hexToBytes(idMd5, idHash);
    hexToBytes(fpMd5, fpHash);

    uint32_t ts32 = (uint32_t)(ts / 1000);
    tsBuf[0] = (ts32 >> 24) & 0xFF;
    tsBuf[1] = (ts32 >> 16) & 0xFF;
    tsBuf[2] = (ts32 >> 8) & 0xFF;
    tsBuf[3] = ts32 & 0xFF;

    std::vector<unsigned char> data(4 + 4 + 4);
    memcpy(data.data(), idHash, 4);
    memcpy(data.data() + 4, fpHash, 4);
    memcpy(data.data() + 8, tsBuf, 4);
    return data;
}

static std::vector<unsigned char> buildAppValidationData(
    const std::string& fingerprint,
    bool isPro,
    double ts) {

    std::string fpMd5 = md5Hex(fingerprint);

    std::vector<unsigned char> data(6 + 1 + 3);
    hexToBytes(fpMd5, data.data());

    data[6] = isPro ? 1 : 0;

    uint32_t ts32 = ((uint32_t)(ts / 1000)) & 0xFFFFFF;
    data[7] = (ts32 >> 16) & 0xFF;
    data[8] = (ts32 >> 8) & 0xFF;
    data[9] = ts32 & 0xFF;

    return data;
}

Napi::Value ValidateEncActivation(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    std::string encId = info[0].As<Napi::String>().Utf8Value();
    std::string fingerprint = info[1].As<Napi::String>().Utf8Value();
    double ts = info[2].As<Napi::Number>().DoubleValue();
    std::string fpPrefix = info[3].As<Napi::String>().Utf8Value();
    std::string signature = info[4].As<Napi::String>().Utf8Value();

    if (fingerprint.find(fpPrefix) != 0)
        return Napi::Boolean::New(env, false);

    // 重新验证当前硬件指纹（不是 JS 传过来的）
    std::string currentFP = computeHardwareFingerprint();
    if (currentFP.find(fpPrefix) != 0)
        return Napi::Boolean::New(env, false);

    auto data = buildEncValidationData(encId, currentFP, ts);
    return Napi::Boolean::New(env, verifyRsaSignature(data.data(), data.size(), signature));
}

Napi::Value ValidateAppActivation(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    std::string fingerprint = info[0].As<Napi::String>().Utf8Value();
    bool isPro = info[1].As<Napi::Boolean>().Value();
    double ts = info[2].As<Napi::Number>().DoubleValue();
    std::string fpPrefix = info[3].As<Napi::String>().Utf8Value();
    std::string signature = info[4].As<Napi::String>().Utf8Value();

    if (fingerprint.find(fpPrefix) != 0)
        return Napi::Boolean::New(env, false);

    std::string currentFP = computeHardwareFingerprint();
    if (currentFP.find(fpPrefix) != 0)
        return Napi::Boolean::New(env, false);

    auto data = buildAppValidationData(currentFP, isPro, ts);
    return Napi::Boolean::New(env, verifyRsaSignature(data.data(), data.size(), signature));
}

Napi::Value GetHardwareFingerprint(const Napi::CallbackInfo& info) {
    return Napi::String::New(info.Env(), computeHardwareFingerprint());
}

Napi::Object InitActivation(Napi::Env env, Napi::Object exports) {
    exports.Set("validateEncActivation",
        Napi::Function::New(env, ValidateEncActivation));
    exports.Set("validateAppActivation",
        Napi::Function::New(env, ValidateAppActivation));
    exports.Set("getHardwareFingerprint",
        Napi::Function::New(env, GetHardwareFingerprint));
    return exports;
}