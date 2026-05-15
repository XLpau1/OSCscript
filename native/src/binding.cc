#include <napi.h>

Napi::Object InitCrypto(Napi::Env env, Napi::Object exports);
Napi::Object InitActivation(Napi::Env env, Napi::Object exports);
Napi::Object InitTrial(Napi::Env env, Napi::Object exports);

// 前向声明安全检测函数（定义在 shared.cc）
bool bootIntegrityCheck();
bool detectFridaInlineHook();
bool detectDYLDInjection();
bool detectPtrace();
int  countLoadedLibraries();
bool detectFridaFiles();
bool verifyNativeCodeIntegrity();
uint64_t getSystemBootTime();
bool detectClockTampering();
void disableCoreDumps();
std::string computeHardwareFingerprint();

Napi::Value SelfCheck(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    return Napi::Boolean::New(env, bootIntegrityCheck());
}

Napi::Value DetectFrida(const Napi::CallbackInfo& info) {
    return Napi::Boolean::New(info.Env(), detectFridaInlineHook());
}

Napi::Value DetectDYLD(const Napi::CallbackInfo& info) {
    return Napi::Boolean::New(info.Env(), detectDYLDInjection());
}

Napi::Value DetectPtrace(const Napi::CallbackInfo& info) {
    return Napi::Boolean::New(info.Env(), detectPtrace());
}

Napi::Value GetLibraryCount(const Napi::CallbackInfo& info) {
    return Napi::Number::New(info.Env(), countLoadedLibraries());
}

Napi::Value GetHWFingerprint(const Napi::CallbackInfo& info) {
    return Napi::String::New(info.Env(), computeHardwareFingerprint());
}

Napi::Value RunSecurityScan(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    Napi::Object result = Napi::Object::New(env);

    bool frida = detectFridaInlineHook();
    bool dyld = detectDYLDInjection();
    bool ptrace = detectPtrace();
    bool fridaFiles = detectFridaFiles();
    bool codeIntact = verifyNativeCodeIntegrity();
    bool clockTampered = detectClockTampering();

    result.Set("frida", Napi::Boolean::New(env, frida));
    result.Set("dyld", Napi::Boolean::New(env, dyld));
    result.Set("ptrace", Napi::Boolean::New(env, ptrace));
    result.Set("fridaFiles", Napi::Boolean::New(env, fridaFiles));
    result.Set("codeIntact", Napi::Boolean::New(env, codeIntact));
    result.Set("clockTampered", Napi::Boolean::New(env, clockTampered));
    result.Set("bootTime", Napi::Number::New(env, (double)getSystemBootTime()));
    result.Set("safe", Napi::Boolean::New(env,
        !frida && !dyld && !ptrace && !fridaFiles && codeIntact && !clockTampered));

    return result;
}

Napi::Object Init(Napi::Env env, Napi::Object exports) {
    // ====== 启动时防护 ======
    disableCoreDumps();

    // ====== 启动完整性自检 ======
    if (!bootIntegrityCheck()) {
        Napi::Error::New(env,
            "OSCSHIELD_INTEGRITY_FAILED: Module has been tampered with"
        ).ThrowAsJavaScriptException();
        return exports;
    }

    InitCrypto(env, exports);
    InitActivation(env, exports);
    InitTrial(env, exports);

    exports.Set("selfCheck", Napi::Function::New(env, SelfCheck));
    exports.Set("detectFrida", Napi::Function::New(env, DetectFrida));
    exports.Set("detectDYLD", Napi::Function::New(env, DetectDYLD));
    exports.Set("detectPtrace", Napi::Function::New(env, DetectPtrace));
    exports.Set("getLibraryCount", Napi::Function::New(env, GetLibraryCount));
    exports.Set("getHardwareFingerprint", Napi::Function::New(env, GetHWFingerprint));
    exports.Set("runSecurityScan", Napi::Function::New(env, RunSecurityScan));

    return exports;
}

NODE_API_MODULE(oscshield, Init)