#ifndef OSCSHIELD_SHARED_H
#define OSCSHIELD_SHARED_H

#include <napi.h>
#include <string>
#include <vector>
#include <cstdint>
#include <cstddef>

// CONFIG_SALT — 旧 .enc 向后兼容
extern const uint8_t CONFIG_SALT_BYTES[];
extern const size_t CONFIG_SALT_LEN;

// --- 工具函数 ---
std::string bytesToHex(const unsigned char* data, size_t len);
void hexToBytes(const std::string& hex, unsigned char* out);
std::vector<unsigned char> base64UrlDecode(const std::string& input);
std::string base64UrlEncode(const unsigned char* data, size_t len);
std::string sha256Hex(const std::string& data);
std::string md5Hex(const std::string& data);

// --- 密钥体系 ---
// 公钥 XOR 分片：buildPublicKey() 运行时组装
std::string buildPublicKey();

// 根密钥：getRootKey() 运行时解 XOR，调用方用完须 OPENSSL_cleanse
std::string getRootKey();

// 启动自检：用内嵌测试数据 + 期望签名验证公钥完整性
bool bootIntegrityCheck();

// RSA 验签（使用组装后的公钥）
bool verifyRsaSignature(const unsigned char* data, size_t dataLen,
                        const std::string& signatureBase64Url);

// --- 硬件指纹（C++ 层，绕开 node-machine-id）---
std::string getHardwareUUID();
std::string getSystemSerialNumber();
std::string getPrimaryMACAddress();
std::string computeHardwareFingerprint();  // SHA256(UUID + serial + MAC)

// --- 反逆向检测 ---
bool detectFridaInlineHook();             // C++ 层检测 open()/dlsym/dlopen 是否被 inline hook
bool detectDYLDInjection();               // 检测 DYLD_INSERT_LIBRARIES 等环境变量
bool detectPtrace();                      // 检测调试器附加 (sysctl)
bool detectExtraLibraries(int baseCount); // 检测是否有额外加载的 dylib
int  countLoadedLibraries();              // 当前进程加载的 dylib 数量
bool detectFridaFiles();                  // 检测 Frida gadget 文件
bool verifyNativeCodeIntegrity();         // 交叉校验关键函数完整性

// --- 时间防篡改 ---
uint64_t getSystemBootTime();             // 获取系统启动时间戳
bool detectClockTampering();              // 检测系统时间是否被回退

// --- 安全内存操作 ---
void secureZeroMemory(void* ptr, size_t len);
void lockMemory(const void* ptr, size_t len);
void unlockMemory(const void* ptr, size_t len);
void disableCoreDumps();                 // 禁用 core dump

// --- 试用 Token 相关（服务端签发，客户端验签）---
// 试用 token 结构: base64url({ fp, issuedAt, expiresAt } + "." + signature)
std::string buildTrialTokenPayload(const std::string& fingerprint,
                                   uint64_t issuedAt, uint64_t expiresAt);
bool verifyTrialToken(const std::string& token,
                      const std::string& expectedFingerprint,
                      uint64_t& outExpiresAt);

// --- 每 ENC 独立盐密钥派生 ---
// encKey = HMAC-SHA256(rootKey, perEncSalt)
std::string deriveEncKey(const std::string& perEncSalt);

#endif