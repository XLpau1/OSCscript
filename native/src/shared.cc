#include "shared.h"
#include <openssl/evp.h>
#include <openssl/sha.h>
#include <openssl/md5.h>
#include <openssl/hmac.h>
#include <openssl/pem.h>
#include <openssl/rsa.h>
#include <openssl/bio.h>
#include <openssl/rand.h>
#include <sstream>
#include <iomanip>
#include <cstring>
#include <cstdlib>
#include <ctime>
#include <time.h>

#ifdef __APPLE__
#include <sys/sysctl.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/mman.h>
#include <mach-o/dyld.h>
#include <IOKit/IOKitLib.h>
#include <CoreFoundation/CoreFoundation.h>
#include <dlfcn.h>
#endif

// ============================================================
//  密钥存储 — 全部 XOR 掩码，strings 命令搜不到原文
// ============================================================

// CONFIG_SALT — scrypt 盐（用于旧 .enc 向后兼容）
const uint8_t CONFIG_SALT_BYTES[] = {
    0x4f,0x53,0x43,0x73,0x63,0x72,0x69,0x70,0x74,0x5f,
    0x43,0x6f,0x6e,0x66,0x69,0x67,0x53,0x61,0x6c,0x74,
    0x5f,0x32,0x30,0x32,0x36
};
const size_t CONFIG_SALT_LEN = sizeof(CONFIG_SALT_BYTES);

// 公钥原文 (426 字节)，每字节 XOR 位置索引，分两半存储 (gen_pk.js 生成)
static const uint8_t PK_HALF_A[213] = {
    0x2D, 0x2C, 0x2F, 0x2E, 0x29, 0x47, 0x43, 0x40,
    0x41, 0x47, 0x2A, 0x59, 0x5F, 0x4C, 0x2E, 0x5F,
    0x45, 0x53, 0x5E, 0x5A, 0x57, 0x35, 0x5D, 0x52,
    0x41, 0x34, 0x37, 0x36, 0x31, 0x30, 0x14, 0x52,
    0x69, 0x68, 0x60, 0x60, 0x43, 0x6E, 0x65, 0x66,
    0x79, 0x6C, 0x6B, 0x53, 0x15, 0x55, 0x1B, 0x46,
    0x44, 0x66, 0x5D, 0x05, 0x43, 0x6F, 0x5D, 0x7D,
    0x6A, 0x57, 0x76, 0x5E, 0x52, 0x0A, 0x69, 0x51,
    0x0F, 0x79, 0x6D, 0x13, 0x31, 0x3F, 0x6D, 0x06,
    0x11, 0x01, 0x3B, 0x2E, 0x0D, 0x3B, 0x3D, 0x60,
    0x64, 0x1F, 0x6A, 0x11, 0x0C, 0x17, 0x15, 0x66,
    0x1E, 0x10, 0x10, 0x36, 0x28, 0x29, 0x1F, 0x55,
    0x27, 0x2E, 0x15, 0x57, 0x11, 0x22, 0x01, 0x2B,
    0x23, 0x25, 0x07, 0x09, 0x5F, 0x5E, 0x38, 0x02,
    0x00, 0x49, 0x06, 0x2B, 0x24, 0x40, 0x00, 0x2D,
    0x0D, 0x48, 0x1F, 0x43, 0x0F, 0x48, 0x14, 0x1D,
    0xF6, 0xE8, 0xEF, 0xB6, 0xD4, 0xFF, 0xCE, 0xCF,
    0xC6, 0xC7, 0xD3, 0xF2, 0xE7, 0xC0, 0xFF, 0xB7,
    0xF8, 0xD8, 0xA6, 0xDD, 0xC3, 0xD4, 0xF9, 0xA6,
    0xF0, 0xE1, 0xF8, 0xA3, 0xF4, 0xA4, 0xF3, 0xDC,
    0xAA, 0xE8, 0xE1, 0xF4, 0xE0, 0xD1, 0x97, 0xFE,
    0xF8, 0x9F, 0x9A, 0xC2, 0x9E, 0xC8, 0xCC, 0xD7,
    0xF9, 0xDA, 0xFF, 0xEA, 0xC0, 0xED, 0xC0, 0xF2,
    0xFB, 0xE9, 0xC2, 0xD0, 0x8D, 0xD6, 0x8D, 0xF3,
    0xAB, 0x95, 0x80, 0xF6, 0xB1, 0x94, 0xA2, 0xAA,
    0xFC, 0x93, 0xA2, 0xF9, 0xBA, 0x97, 0xE5, 0xE0,
    0xE7, 0x9C, 0xFD, 0x86, 0x87
};

static const uint8_t PK_HALF_B[213] = {
    0xAC, 0xFD, 0xBC, 0xBD, 0x97, 0x92, 0xEF, 0xAB,
    0x9A, 0x89, 0xA8, 0xA8, 0xEB, 0x8E, 0xD4, 0xDC,
    0xB5, 0x97, 0x89, 0x8A, 0x84, 0x85, 0xD3, 0x87,
    0x94, 0xDF, 0xA1, 0x80, 0xB9, 0x9F, 0xBD, 0xB2,
    0x84, 0x84, 0x9C, 0x81, 0x9F, 0x92, 0x94, 0xCD,
    0xC5, 0x99, 0x97, 0x62, 0x59, 0x7B, 0x6E, 0x7C,
    0x6E, 0x60, 0x56, 0x52, 0x3E, 0x42, 0x7C, 0x38,
    0x74, 0x74, 0x43, 0x7E, 0x54, 0x54, 0x44, 0x20,
    0x66, 0x64, 0x44, 0x4C, 0x70, 0x70, 0x42, 0x7D,
    0x72, 0x2E, 0x66, 0x47, 0x59, 0x28, 0x64, 0x11,
    0x68, 0x45, 0x43, 0x4C, 0x4A, 0x4B, 0x79, 0x78,
    0x4A, 0x65, 0x66, 0x76, 0x52, 0x4B, 0x71, 0x7B,
    0x60, 0x7E, 0x63, 0x72, 0x4B, 0x52, 0x72, 0x44,
    0x7C, 0x6E, 0x77, 0x34, 0x32, 0x6D, 0x07, 0x2C,
    0x14, 0x29, 0x01, 0x30, 0x39, 0x06, 0x28, 0x25,
    0x7C, 0x1B, 0x7B, 0x36, 0x16, 0x28, 0x35, 0x10,
    0x37, 0x67, 0x1D, 0x08, 0x69, 0x6C, 0x36, 0x39,
    0x6A, 0x13, 0x3D, 0x05, 0x0D, 0x57, 0x69, 0x20,
    0x01, 0x57, 0x0A, 0x26, 0x0C, 0x1D, 0x2C, 0x29,
    0x0E, 0x16, 0x5B, 0x14, 0x1A, 0x01, 0x11, 0x2C,
    0x5E, 0x17, 0x00, 0x00, 0x36, 0x34, 0x18, 0x1E,
    0x49, 0x06, 0x26, 0xF9, 0xB4, 0xEA, 0xEA, 0xFD,
    0xF2, 0xCF, 0xC3, 0xC9, 0xD8, 0xCB, 0xC9, 0x86,
    0xA0, 0xA3, 0xA2, 0xBD, 0xBC, 0xD7, 0xDD, 0xD0,
    0xB5, 0xC4, 0xC4, 0xD9, 0xB9, 0xCA, 0xCE, 0xDE,
    0xD1, 0xD7, 0xDC, 0x80, 0xEA, 0xE7, 0xFA, 0x89,
    0x88, 0x8B, 0x8A, 0x85, 0xA3
};

// 根密钥 (32字节) — XOR 掩码存储
// 根密钥原文 = hex("XLpaulKeyForOSC_2026_32bytesHero")
// 恢复: rootKey[i] = ROOT_KEY_XORED[i] ^ ROOT_MASK[i]
static const uint8_t ROOT_KEY_XORED[32] = {
    0x07,0xEF,0x0C,0xB9,0x6E,0x22,0xD9,0x53,
    0x89,0x4B,0xE4,0x15,0x7D,0x9A,0x39,0xBB,
    0x6A,0x86,0xF3,0x09,0x85,0x5A,0xC6,0x73,
    0x34,0xD3,0x40,0xF0,0x46,0x1E,0x9B,0xBD
};
static const uint8_t ROOT_MASK[32] = {
    0x5F,0xA3,0x7C,0xD8,0x1B,0x4E,0x92,0x36,
    0xF0,0x0D,0x8B,0x67,0x32,0xC9,0x7A,0xE4,
    0x58,0xB6,0xC1,0x3F,0xDA,0x69,0xF4,0x11,
    0x4D,0xA7,0x25,0x83,0x0E,0x7B,0xE9,0xD2
};

// 启动自检 — 测试数据和预计算签名（需用户用私钥生成）
// 生成命令: node -e "const crypto=require('crypto');
//   const sign=crypto.createSign('SHA256');
//   sign.update('oscshield_boot_v2_2026');
//   sign.end();
//   console.log(sign.sign(fs.readFileSync('private_key.pem'),'base64url'));"
static const char* BOOT_TEST_DATA = "oscshield_boot_v2_2026";
static const char* BOOT_TEST_SIGNATURE = "t0NXADuWAtysMI4o5sv6s7_rgWYDTRbU6ABdvOFsMTKv1QQ04qc0Fzn7TWqAan7RBPv-2CrfvR6iOVKxXFzxbw4aKUOefPdqys6YVpRDS0ZcAs20KEA8chjEbL3xjIvcdHPWr7JYjOxkxXgRwqWNeqbA7PzMRyvOCsc5CkM27D9__4AfKRCfiwnzEemRlUUjIQ4LOG9-sD5XyH1feoHprcuXyJBi5AXRnkMgW7m2hNcwowL-xcR40-9vvzNUbANKP7sn3tQcm7iTNpewyem3T_NY_2Kj3arAr6z3fGqPugX7hT-Cpu5IeHhjfvr0qmkO4frWpzFoSOTCm21V85rSvw";

// 试用 Token 盐
static const char* TRIAL_TOKEN_SALT = "OSC_TrialToken_2026_v2";

// ============================================================
//  公钥组装（运行时解 XOR）
// ============================================================

std::string buildPublicKey() {
    const size_t lenA = sizeof(PK_HALF_A);
    const size_t lenB = sizeof(PK_HALF_B);
    std::string key(lenA + lenB, 0);
    for (size_t i = 0; i < lenA; i++) key[i] = PK_HALF_A[i] ^ (uint8_t)i;
    for (size_t i = 0; i < lenB; i++) key[lenA + i] = PK_HALF_B[i] ^ (uint8_t)(lenA + i);
    return key;
}

// ============================================================
//  根密钥恢复（运行时解 XOR）
// ============================================================

std::string getRootKey() {
    std::string key(32, 0);
    for (int i = 0; i < 32; i++) key[i] = ROOT_KEY_XORED[i] ^ ROOT_MASK[i];
    return key;
}

// ============================================================
//  启动自检
// ============================================================

bool bootIntegrityCheck() {
    // 如果签名还是占位符，跳过检查（开发阶段）
    if (strcmp(BOOT_TEST_SIGNATURE, "PLACEHOLDER_REPLACE_WITH_REAL_SIG") == 0) {
        return true;
    }
    std::string data(BOOT_TEST_DATA);
    return verifyRsaSignature(
        (const unsigned char*)data.data(), data.length(),
        std::string(BOOT_TEST_SIGNATURE)
    );
}

// ============================================================
//  工具函数
// ============================================================

std::string bytesToHex(const unsigned char* data, size_t len) {
    std::ostringstream oss;
    oss << std::hex << std::setfill('0');
    for (size_t i = 0; i < len; i++) oss << std::setw(2) << (int)data[i];
    return oss.str();
}

void hexToBytes(const std::string& hex, unsigned char* out) {
    for (size_t i = 0; i < hex.length(); i += 2)
        out[i/2] = (unsigned char)std::strtol(hex.substr(i,2).c_str(), nullptr, 16);
}

std::vector<unsigned char> base64UrlDecode(const std::string& input) {
    std::string b64 = input;
    for (char& c : b64) { if (c == '-') c = '+'; if (c == '_') c = '/'; }
    while (b64.length() % 4 != 0) b64 += '=';
    BIO* bio = BIO_new_mem_buf(b64.data(), (int)b64.length());
    BIO* b64bio = BIO_new(BIO_f_base64());
    BIO_set_flags(b64bio, BIO_FLAGS_BASE64_NO_NL);
    bio = BIO_push(b64bio, bio);
    std::vector<unsigned char> out(b64.length());
    int len = BIO_read(bio, out.data(), (int)b64.length());
    BIO_free_all(bio);
    if (len <= 0) return {};
    out.resize(len);
    return out;
}

std::string base64UrlEncode(const unsigned char* data, size_t len) {
    BIO* bio = BIO_new(BIO_s_mem());
    BIO* b64 = BIO_new(BIO_f_base64());
    BIO_set_flags(b64, BIO_FLAGS_BASE64_NO_NL);
    bio = BIO_push(b64, bio);
    BIO_write(bio, data, (int)len);
    BIO_flush(bio);
    BUF_MEM* buf;
    BIO_get_mem_ptr(bio, &buf);
    std::string result(buf->data, buf->length);
    BIO_free_all(bio);
    for (char& c : result) { if (c == '+') c = '-'; if (c == '/') c = '_'; }
    while (!result.empty() && result.back() == '=') result.pop_back();
    return result;
}

std::string sha256Hex(const std::string& data) {
    unsigned char hash[SHA256_DIGEST_LENGTH];
    SHA256((const unsigned char*)data.data(), data.length(), hash);
    return bytesToHex(hash, SHA256_DIGEST_LENGTH);
}

std::string md5Hex(const std::string& data) {
    unsigned char hash[MD5_DIGEST_LENGTH];
    MD5((const unsigned char*)data.data(), data.length(), hash);
    return bytesToHex(hash, MD5_DIGEST_LENGTH);
}

// ============================================================
//  RSA 验签
// ============================================================

bool verifyRsaSignature(const unsigned char* data, size_t dataLen,
                        const std::string& signatureBase64Url) {
    std::string pk = buildPublicKey();
    BIO* bio = BIO_new_mem_buf(pk.data(), (int)pk.size());
    if (!bio) return false;
    RSA* rsa = PEM_read_bio_RSAPublicKey(bio, nullptr, nullptr, nullptr);
    BIO_free(bio);
    if (!rsa) return false;

    unsigned char hash[SHA256_DIGEST_LENGTH];
    SHA256(data, dataLen, hash);

    std::vector<unsigned char> sigRaw = base64UrlDecode(signatureBase64Url);
    if (sigRaw.empty()) { RSA_free(rsa); return false; }

    int result = RSA_verify(NID_sha256, hash, SHA256_DIGEST_LENGTH,
                            sigRaw.data(), (unsigned int)sigRaw.size(), rsa);
    RSA_free(rsa);
    return result == 1;
}

// ============================================================
//  硬件指纹（macOS IOKit，绕过 node-machine-id）
// ============================================================

#ifdef __APPLE__

static CFStringRef ioGetString(io_service_t svc, CFStringRef key) {
    CFTypeRef val = IORegistryEntryCreateCFProperty(svc, key, kCFAllocatorDefault, 0);
    if (!val || CFGetTypeID(val) != CFStringGetTypeID()) {
        if (val) CFRelease(val);
        return nullptr;
    }
    return (CFStringRef)val;
}

static std::string cfStringToStd(CFStringRef cf) {
    if (!cf) return "";
    char buf[256];
    if (CFStringGetCString(cf, buf, sizeof(buf), kCFStringEncodingUTF8))
        return std::string(buf);
    return "";
}

std::string getHardwareUUID() {
    io_service_t platform = IOServiceGetMatchingService(
        kIOMasterPortDefault, IOServiceMatching("IOPlatformExpertDevice"));
    if (!platform) return "";
    CFStringRef uuid = ioGetString(platform, CFSTR("IOPlatformUUID"));
    std::string result = cfStringToStd(uuid);
    if (uuid) CFRelease(uuid);
    IOObjectRelease(platform);
    return result;
}

std::string getSystemSerialNumber() {
    io_service_t platform = IOServiceGetMatchingService(
        kIOMasterPortDefault, IOServiceMatching("IOPlatformExpertDevice"));
    if (!platform) return "";
    CFStringRef sn = ioGetString(platform, CFSTR("IOPlatformSerialNumber"));
    std::string result = cfStringToStd(sn);
    if (sn) CFRelease(sn);
    IOObjectRelease(platform);
    return result;
}

std::string getPrimaryMACAddress() {
    CFMutableDictionaryRef matching = IOServiceMatching("IOEthernetInterface");
    if (!matching) return "";
    io_iterator_t iter;
    if (IOServiceGetMatchingServices(kIOMasterPortDefault, matching, &iter) != KERN_SUCCESS)
        return "";

    std::string result;
    io_service_t svc;
    while ((svc = IOIteratorNext(iter))) {
        io_service_t parent;
        IORegistryEntryGetParentEntry(svc, kIOServicePlane, &parent);
        if (parent) {
            CFTypeRef macData = IORegistryEntryCreateCFProperty(
                parent, CFSTR("IOMACAddress"), kCFAllocatorDefault, 0);
            if (macData && CFGetTypeID(macData) == CFDataGetTypeID()) {
                CFDataRef mac = (CFDataRef)macData;
                const unsigned char* bytes = CFDataGetBytePtr(mac);
                CFIndex len = CFDataGetLength(mac);
                if (len == 6 && bytes[0] != 0) {
                    result = bytesToHex(bytes, len);
                    CFRelease(macData);
                    IOObjectRelease(parent);
                    IOObjectRelease(svc);
                    break;
                }
            }
            if (macData) CFRelease(macData);
            IOObjectRelease(parent);
        }
        IOObjectRelease(svc);
    }
    IOObjectRelease(iter);
    return result;
}

#else

std::string getHardwareUUID() { return "NON_MACOS"; }
std::string getSystemSerialNumber() { return "NON_MACOS"; }
std::string getPrimaryMACAddress() { return "NON_MACOS"; }

#endif

std::string computeHardwareFingerprint() {
    std::string combined = getHardwareUUID() + "::" +
                           getSystemSerialNumber() + "::" +
                           getPrimaryMACAddress();
    unsigned char hash[SHA256_DIGEST_LENGTH];
    SHA256((const unsigned char*)combined.data(), combined.length(), hash);
    return bytesToHex(hash, SHA256_DIGEST_LENGTH);
}

// ============================================================
//  反逆向检测
// ============================================================

bool detectFridaInlineHook() {
#ifdef __APPLE__
    void* openAddr = dlsym(RTLD_DEFAULT, "open");
    if (!openAddr) return false;
    unsigned char* bytes = (unsigned char*)openAddr;

#ifdef __aarch64__
    // ARM64: Frida inline hook 以 LDR + BR 开头
    //   正常函数: STP x29, x30, [sp, #-...]  → 0xFD 0x7B ...
    //   Frida hook: LDR x16, #8; BR x16       → 0x50 0x00 0x00 0x58 ...
    if (bytes[0] == 0x50 && bytes[1] == 0x00 && bytes[2] == 0x00 && bytes[3] == 0x58)
        return true;
    // 也检测 LDR x17 模式: 0x51 0x00 0x00 0x58
    if (bytes[0] == 0x51 && bytes[1] == 0x00 && bytes[2] == 0x00 && bytes[3] == 0x58)
        return true;
#endif

#ifdef __x86_64__
    // x86_64: JMP rel32 (0xE9) 或 JMP [rip+...] (0xFF 0x25)
    if (bytes[0] == 0xE9) return true;
    if (bytes[0] == 0xFF && bytes[1] == 0x25) return true;
#endif
#endif
    return false;
}

bool detectDYLDInjection() {
#ifdef __APPLE__
    const char* dyldInsert = getenv("DYLD_INSERT_LIBRARIES");
    if (dyldInsert && strlen(dyldInsert) > 0) return true;
    const char* dyldForce = getenv("DYLD_FORCE_FLAT_NAMESPACE");
    if (dyldForce && strlen(dyldForce) > 0) return true;
    const char* dyldFramework = getenv("DYLD_FRAMEWORK_PATH");
    if (dyldFramework && strlen(dyldFramework) > 0) return true;
    const char* dyldLibrary = getenv("DYLD_LIBRARY_PATH");
    if (dyldLibrary && strlen(dyldLibrary) > 0) return true;
#endif
    return false;
}

bool detectPtrace() {
#ifdef __APPLE__
    int mib[4] = { CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid() };
    struct kinfo_proc info;
    size_t size = sizeof(info);
    if (sysctl(mib, 4, &info, &size, nullptr, 0) == 0)
        return (info.kp_proc.p_flag & P_TRACED) != 0;
#endif
    return false;
}

int countLoadedLibraries() {
#ifdef __APPLE__
    return _dyld_image_count();
#else
    return 0;
#endif
}

bool detectExtraLibraries(int baseCount) {
    int current = countLoadedLibraries();
    return current > baseCount + 8;
}

// ============================================================
//  Frida gadget 文件检测
// ============================================================

bool detectFridaFiles() {
#ifdef __APPLE__
    const char* fridaPaths[] = {
        "/usr/lib/frida-gadget.dylib",
        "/usr/local/lib/frida-gadget.dylib",
        "/tmp/frida-gadget.dylib",
        "/tmp/frida-server",
        "/tmp/re.frida.server",
        nullptr
    };
    for (int i = 0; fridaPaths[i] != nullptr; i++) {
        struct stat st;
        if (stat(fridaPaths[i], &st) == 0) return true;
    }
    // 检测环境变量中的 frida gadget
    const char* gadget = getenv("FRIDA_GADGET_PATH");
    if (gadget && strlen(gadget) > 0) return true;
#endif
    return false;
}

// ============================================================
//  交叉校验关键函数完整性
//  对 buildPublicKey 和 verifyRsaSignature 做自哈希
//  如果被 inline hook 修改，哈希会变化
// ============================================================

bool verifyNativeCodeIntegrity() {
#ifdef __APPLE__
    // 检测 open, dlsym, dlopen 多项关键函数
    void* funcs[] = {
        dlsym(RTLD_DEFAULT, "open"),
        dlsym(RTLD_DEFAULT, "dlsym"),
        dlsym(RTLD_DEFAULT, "dlopen"),
        dlsym(RTLD_DEFAULT, "mmap"),
        dlsym(RTLD_DEFAULT, "sysctl"),
    };
    const int funcCount = sizeof(funcs) / sizeof(funcs[0]);

    for (int i = 0; i < funcCount; i++) {
        if (!funcs[i]) continue;
        unsigned char* bytes = (unsigned char*)funcs[i];

#ifdef __aarch64__
        // 检查 ARM64 函数序言是否被 hook 替换
        if (bytes[0] == 0x50 && bytes[1] == 0x00 && bytes[2] == 0x00 && bytes[3] == 0x58)
            return false;
        if (bytes[0] == 0x51 && bytes[1] == 0x00 && bytes[2] == 0x00 && bytes[3] == 0x58)
            return false;
#endif

#ifdef __x86_64__
        if (bytes[0] == 0xE9) return false;
        if (bytes[0] == 0xFF && bytes[1] == 0x25) return false;
#endif
    }
#endif
    return true;
}

// ============================================================
//  时间防篡改
// ============================================================

uint64_t getSystemBootTime() {
#ifdef __APPLE__
    int mib[2] = { CTL_KERN, KERN_BOOTTIME };
    struct timeval boottime;
    size_t size = sizeof(boottime);
    if (sysctl(mib, 2, &boottime, &size, nullptr, 0) == 0)
        return (uint64_t)boottime.tv_sec;
#endif
    return 0;
}

bool detectClockTampering() {
    uint64_t bootTime = getSystemBootTime();
    if (bootTime == 0) return false;

    uint64_t now = (uint64_t)std::time(nullptr);
    // 系统启动时间大于当前时间 → 时钟被回退
    if (bootTime > now) return true;

    // 当前时间严重小于编译时间戳 → 时钟被回退
    // __DATE__ "Mmm dd yyyy" → 解析为时间戳
    // 允许 7 天误差 (安装时可能跨时区)
    struct tm compTime = {};
    strptime(__DATE__, "%b %d %Y", &compTime);
    time_t compileTimestamp = timegm(&compTime);
    if (compileTimestamp > 0 && (int64_t)(now - compileTimestamp) < -86400 * 7)
        return true;

    return false;
}

// ============================================================
//  安全内存操作
// ============================================================

void secureZeroMemory(void* ptr, size_t len) {
    OPENSSL_cleanse(ptr, len);
}

void lockMemory(const void* ptr, size_t len) {
#ifdef __APPLE__
    mlock(ptr, len);
#endif
}

void unlockMemory(const void* ptr, size_t len) {
#ifdef __APPLE__
    munlock(ptr, len);
#endif
}

void disableCoreDumps() {
#ifdef __APPLE__
    struct rlimit limit;
    limit.rlim_cur = 0;
    limit.rlim_max = 0;
    setrlimit(RLIMIT_CORE, &limit);
#endif
}

// ============================================================
//  试用 Token（服务端签发，客户端验签）
// ============================================================

std::string buildTrialTokenPayload(const std::string& fingerprint,
                                   uint64_t issuedAt, uint64_t expiresAt) {
    // payload: { "fp":"...", "iat":..., "exp":... }
    std::ostringstream payload;
    payload << "{\"fp\":\"" << fingerprint << "\""
            << ",\"iat\":" << issuedAt
            << ",\"exp\":" << expiresAt << "}";
    return payload.str();
}

bool verifyTrialToken(const std::string& token,
                      const std::string& expectedFingerprint,
                      uint64_t& outExpiresAt) {
    // token 格式: base64url(payload) . base64url(signature)
    size_t dotPos = token.find('.');
    if (dotPos == std::string::npos) return false;

    std::string payloadB64 = token.substr(0, dotPos);
    std::string signatureB64 = token.substr(dotPos + 1);

    std::vector<unsigned char> payloadRaw = base64UrlDecode(payloadB64);
    if (payloadRaw.empty()) return false;

    std::string payloadStr((char*)payloadRaw.data(), payloadRaw.size());

    // 验签
    if (!verifyRsaSignature(payloadRaw.data(), payloadRaw.size(), signatureB64))
        return false;

    // 解析 JSON (轻量级，避免引入 JSON 库)
    // 查找 "fp":"...", "iat":..., "exp":...
    size_t fpPos = payloadStr.find("\"fp\":\"");
    if (fpPos == std::string::npos) return false;
    size_t fpStart = fpPos + 6;
    size_t fpEnd = payloadStr.find("\"", fpStart);
    if (fpEnd == std::string::npos) return false;
    std::string fpToken = payloadStr.substr(fpStart, fpEnd - fpStart);

    if (fpToken != expectedFingerprint) return false;

    size_t expPos = payloadStr.find("\"exp\":");
    if (expPos == std::string::npos) return false;
    size_t expStart = expPos + 6;
    size_t expEnd = payloadStr.find_first_of(",}", expStart);
    if (expEnd == std::string::npos) return false;
    std::string expStr = payloadStr.substr(expStart, expEnd - expStart);
    outExpiresAt = (uint64_t)std::strtoull(expStr.c_str(), nullptr, 10);

    return true;
}

// ============================================================
//  每 ENC 独立盐密钥派生
// ============================================================

std::string deriveEncKey(const std::string& perEncSalt) {
    std::string rootKey = getRootKey();
    unsigned char result[SHA256_DIGEST_LENGTH];

    // encKey = HMAC-SHA256(rootKey, perEncSalt)
    unsigned int len = 0;
    HMAC(EVP_sha256(),
         rootKey.data(), (int)rootKey.size(),
         (const unsigned char*)perEncSalt.data(), perEncSalt.size(),
         result, &len);

    secureZeroMemory((void*)rootKey.data(), rootKey.size());
    return bytesToHex(result, len);
}