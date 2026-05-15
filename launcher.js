const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const url = require('url');
const { spawn, execSync } = require('child_process');
const { machineIdSync } = require('node-machine-id');
const WebSocket = require('ws');

const {
    decryptData, verifySignature: utilsVerifySignature,
    deriveKeyFromPassword, hashSHA256, encryptWithPublicKey,
    deriveEncKey, getLegacyEncKey
} = require('./shared/crypto-utils');
const { getMachineFingerprint } = require('./shared/secure-storage');
const { LicenseManager } = require('./js/license-manager');
const { ActivationManager } = require('./js/activation-manager');
const { TrialManager, TRIAL_PATH, setServerUrl, getServerUrl } = require('./js/trial-manager');

let oscshield = null;
try {
    oscshield = require('./shared/load-oscshield')(__dirname);
} catch (e) {
    console.error('[FATAL] oscshield 加载失败:', e.message);
    process.exit(1);
}

const licenseManager = new LicenseManager();
const activationManager = new ActivationManager();
let trialManager = null;

(function antiDebug() {
  if (process.env.ELECTRON_RUN_AS_NODE) return;
  if (process.argv.includes('--inspect') || process.argv.includes('--inspect-brk') || process.argv.includes('--remote-debugging-port')) {
    console.error('[Security] Debug flags detected in backend');
    process.exit(1);
  }
  setInterval(() => {
    try {
      const start = Date.now();
      debugger;
      if (Date.now() - start > 100) {
        console.error('[Security] Debugger pause detected in backend');
        process.exit(1);
      }
    } catch (e) {}
  }, 5000);
})();

const API_PORT = 31416;
const WS_PORT = 31417;
let BASE_DIR = __dirname;
if (__dirname.includes('/snapshot/')) BASE_DIR = path.dirname(process.execPath);

// 生成安全随机 Token 用于 API/WebSocket 认证
const AUTH_TOKEN = crypto.randomBytes(32).toString('hex');
const AUTH_HEADER = 'x-oscs-act';

// NAS 飞牛签名服务认证 Token（持久化存储，首次自动生成）
const INTERNAL_TOKEN_FILE = path.join(USER_OSC_DIR, 'sign_pool', '.internal_token');
let INTERNAL_TOKEN;
if (fs.existsSync(INTERNAL_TOKEN_FILE)) {
    INTERNAL_TOKEN = fs.readFileSync(INTERNAL_TOKEN_FILE, 'utf8').trim();
} else {
    INTERNAL_TOKEN = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(INTERNAL_TOKEN_FILE, INTERNAL_TOKEN, 'utf8');
}
const PENDING_DIR = path.join(USER_OSC_DIR, 'sign_pool', 'pending');
const SIGNED_DIR = path.join(USER_OSC_DIR, 'sign_pool', 'signed');
const BACKUP_DIR = path.join(USER_OSC_DIR, 'sign_pool', 'backup');
[PENDING_DIR, SIGNED_DIR, BACKUP_DIR].forEach(d => {
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
});

// 统一 OSC 目录大小写（修复 D001）
const DOCUMENTS_DIR = path.join(os.homedir(), 'Documents');
function normalizeOSCDir() {
    const possibleLowerDir = path.join(DOCUMENTS_DIR, 'osc');
    const possibleUpperDir = path.join(DOCUMENTS_DIR, 'OSC');
    
    if (fs.existsSync(possibleLowerDir) && !fs.existsSync(possibleUpperDir)) {
        // 存在小写osc，需要重命名为大写
        fs.renameSync(possibleLowerDir, possibleUpperDir);
        console.log('[INFO] 已将小写 osc 目录重命名为 OSC');
    }
    return possibleUpperDir;
}
const USER_OSC_DIR = normalizeOSCDir();
if (!fs.existsSync(USER_OSC_DIR)) {
    fs.mkdirSync(USER_OSC_DIR, { recursive: true });
}

// 路径验证函数（修复 S001: 路径穿越漏洞）
function isSafePath(filePath, allowedDirs) {
    const resolvedPath = path.normalize(filePath);
    for (const dir of allowedDirs) {
        const resolvedDir = path.normalize(dir);
        if (resolvedPath.startsWith(resolvedDir)) {
            return true;
        }
    }
    return false;
}

// 安全的路径访问：只允许 BASE_DIR 和 USER_OSC_DIR
const ALLOWED_DIRS = [BASE_DIR, USER_OSC_DIR];

// 内存日志系统
let memoryLogs = [];

// 日志上限配置（修复 S009）
const MAX_LOGS = 1000;

// A005: 日志过滤配置 - 过滤高频无用日志
const IGNORE_LOG_PATTERNS = [
    '/updates',      // 电平表每秒20条
    '/listen',       // listen 消息
    'time=',         // ping 时间
    'level',         // 电平信息
    '/time',         // 时间同步
    'reply timeout', // listen 超时（高频）
];

function shouldSuppressLog(msg) {
    if (typeof msg !== 'string') return false;
    return IGNORE_LOG_PATTERNS.some(pattern => msg.includes(pattern));
}

// 简单的日志编码函数 - 用于混淆日志内容
function encodeLog(log) {
    return Buffer.from(log).toString('base64');
}

// 限制日志数量
function pushLogWithLimit(logEntry) {
    memoryLogs.push(logEntry);
    if (memoryLogs.length > MAX_LOGS) {
        memoryLogs = memoryLogs.slice(-MAX_LOGS);
    }
}

// 日志记录函数 - 只记录错误和警告信息到内存
function logError(message, error = null) {
    const timestamp = new Date().toISOString();
    let logEntry = `[${timestamp}] ERROR: ${message}`;
    
    if (error) {
        logEntry += `\n${error.stack || error.message || error}`;
    }
    
    console.error(logEntry);
    
    // 编码并存储到内存（带上限）
    pushLogWithLimit(encodeLog(logEntry));
}

function logWarn(message) {
    const timestamp = new Date().toISOString();
    const logEntry = `[${timestamp}] WARN: ${message}`;
    
    console.warn(logEntry);
    
    // 编码并存储到内存（带上限）
    pushLogWithLimit(encodeLog(logEntry));
}

function copyResourceIfNotExists(srcDir, destDir) {
    if (!fs.existsSync(srcDir)) return;
    const files = fs.readdirSync(srcDir);
    files.forEach(file => {
        const src = path.join(srcDir, file);
        const dest = path.join(destDir, file);
        if (!fs.existsSync(dest)) {
            fs.copyFileSync(src, dest);
            console.log(`[INFO] 已复制资源: ${file}`);
        }
    });
}

let userOSCDirInitialized = false;

function initializeUserOSCDir() {
    // B002: 防止重复初始化
    if (userOSCDirInitialized) return;
    userOSCDirInitialized = true;
    
    const RESOURCES_DIR = path.join(BASE_DIR, 'Resources');
    const configsDest = path.join(USER_OSC_DIR, 'configs');
    const imgDest = path.join(USER_OSC_DIR, 'img');

    if (!fs.existsSync(configsDest)) {
        fs.mkdirSync(configsDest, { recursive: true });
        copyResourceIfNotExists(path.join(RESOURCES_DIR, 'default_configs'), configsDest);
    }
    if (!fs.existsSync(imgDest)) {
        fs.mkdirSync(imgDest, { recursive: true });
        copyResourceIfNotExists(path.join(RESOURCES_DIR, 'default_img'), imgDest);
    }
    
    // 从应用的img目录复制图标到用户的img目录
    const appImgDir = path.join(BASE_DIR, 'img');
    if (fs.existsSync(appImgDir)) {
        copyResourceIfNotExists(appImgDir, imgDest);
    }
    
    // 创建默认的device-icons.json配置文件（如果不存在）
    const deviceIconsConfigPath = path.join(USER_OSC_DIR, 'device-icons.json');
    if (!fs.existsSync(deviceIconsConfigPath)) {
        const defaultConfig = [
            {
                "keywords": ["qlab 5", "qlab5"],
                "icon": "qlab5.png"
            },
            {
                "keywords": ["qlab 4", "qlab4"],
                "icon": "qlab4.png"
            },
            {
                "keywords": ["reaper"],
                "icon": "Reaper.png"
            },
            {
                "keywords": ["m32"],
                "icon": "m32.png"
            },
            {
                "keywords": ["apple", "mac"],
                "icon": "apple.png"
            }
        ];
        fs.writeFileSync(deviceIconsConfigPath, JSON.stringify(defaultConfig, null, 2));
        console.log('[INFO] 已创建默认 device-icons.json 配置');
    }
}
initializeUserOSCDir();

const CONFIGS_DIR = path.join(USER_OSC_DIR, 'configs');
const OSC_DIR = USER_OSC_DIR;
const OSC_ENTRY = path.join(OSC_DIR, 'index.js');
const LICENSE_PATH = path.join(USER_OSC_DIR, 'license.lic');
const AUTH_FILE = path.join(USER_OSC_DIR, 'osc_auth.conf');
const STATUS_FILE = path.join(USER_OSC_DIR, 'forwarder_status.json');
const PORT_CONFIG_FILE = path.join(USER_OSC_DIR, 'port.txt');
const SINGLE_INSTANCE_LOCK = path.join(os.tmpdir(), 'oscscript_instance.lock');

let oscProcesses = [];
let currentConfig = null;
let currentMode = 'single';
let featureLevel = 'free';
let forwarderProcess = null;
let forwarderReady = false;
let pendingForwarderCommands = [];

let standbyProcess = null;
let standbyReady = false;
let isFailoverInProgress = false;
const HOT_STANDBY_FLAG = path.join(USER_OSC_DIR, 'hot_standby.enable');
const HOT_STANDBY_ENABLED = fs.existsSync(HOT_STANDBY_FLAG);

// 我们等一下再初始化 WebSocket，等加载完配置
let wss;
let wsClients = [];

function initWebSocket() {
    wss = new WebSocket.Server({ port: actualWS_PORT });

    wss.on('connection', function connection(ws, req) {
        // 验证连接请求
        if (!isValidWebSocketAuth(req.headers, req.url)) {
            console.log('WebSocket 连接被拒绝：认证失败');
            ws.close(1008, 'Unauthorized');
            return;
        }

        wsClients.push(ws);
        console.log('WebSocket 客户端已连接');

        try {
            let initDevices = [];
            let mainDeviceId = null;
            let needPassword = false;
            try {
                const stat = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8'));
                initDevices = (stat.devices || []).map(d => ({ ...d, isLocal: isLocalIP(d.ip) }));
                mainDeviceId = stat.mainDeviceId || null;
                needPassword = stat.needPassword || false;
            } catch (e) { log('ERROR', `加载设备状态失败: ${e.message}`); }
            
            // 先用伪证书快速发送初始状态
            const initEvent = {
                type: 'initial_state',
                running: oscProcesses.length > 0,
                config: currentConfig?.title || null,
                mode: currentMode,
                featureLevel: featureLevel,
                devices: initDevices,
                mainDeviceId: mainDeviceId,
                needPassword: needPassword,
                apiPort: actualAPI_PORT,
                wsPort: actualWS_PORT
            };
            ws.send(JSON.stringify(initEvent));
            
            // 异步获取真实授权等级并更新
            setTimeout(() => {
                try {
                    const realLevel = getLicenseLevel();
                    if (realLevel !== featureLevel) {
                        featureLevel = realLevel;
                        ws.send(JSON.stringify({
                            type: 'level_changed',
                            level: realLevel
                        }));
                        log('INFO', `授权等级已更新: ${realLevel}`);
                    }
                } catch (e) {
                    log('ERROR', `获取真实授权等级失败: ${e.message}`);
                }
            }, 50);
        } catch (e) { log('ERROR', `发送初始状态失败: ${e.message}`); }

        ws.on('close', () => {
            wsClients = wsClients.filter(c => c !== ws);
        });
        
        // S011: WebSocket 错误时也清理客户端
        ws.on('error', (err) => {
            log('ERROR', `WebSocket 错误: ${err.message}`);
            wsClients = wsClients.filter(c => c !== ws);
        });
    });
}

function broadcastToClients(eventObj) {
    const msg = JSON.stringify(eventObj);
    wsClients.forEach(ws => {
        if (ws.readyState === WebSocket.OPEN) {
            ws.send(msg);
        }
    });
}

// 清除内存日志
function resetLogs() {
    memoryLogs = [];
}

// 修改现有的log函数，使用内存存储和编码
function log(level, msg) {
    const line = `[${new Date().toLocaleString('zh-CN', { hour12: false })}] [${level}] ${msg}\n`;
    
    // 所有日志都输出到控制台
    if (level === 'ERROR') {
        console.error(line);
    } else if (level === 'WARN') {
        console.warn(line);
    } else {
        // 高频无用日志不上控制台
        if (!shouldSuppressLog(msg)) {
            console.log(line);
        }
    }
    
    // 只有错误和警告才存储到内存（编码后）（修复 S009: 带上限）
    if (level === 'ERROR' || level === 'WARN') {
        pushLogWithLimit(encodeLog(line));
    }
}

function killProcessOnPort(port) {
    try {
        const cmd = `lsof -ti :${port} | xargs kill -9 2>/dev/null`;
        execSync(cmd, { stdio: 'ignore' });
    } catch (e) {}
}
// ======== 单实例检查 & 端口配置 ========
let actualAPI_PORT = API_PORT;
let actualWS_PORT = WS_PORT;

// 读取端口配置（修复 D002）
function loadPortConfig() {
    if (fs.existsSync(PORT_CONFIG_FILE)) {
        try {
            const portStr = fs.readFileSync(PORT_CONFIG_FILE, 'utf8').trim();
            const port = parseInt(portStr);
            if (!isNaN(port) && port >= 1024 && port <= 65535) {
                actualAPI_PORT = port;
                actualWS_PORT = port + 1;
                console.log(`[INFO] 使用配置文件端口: ${actualAPI_PORT}`);
            }
        } catch (e) {
            console.log('[INFO] 读取端口配置失败，使用默认值');
        }
    }
}
loadPortConfig();

// 单实例锁（修复 D002 & S006）
function tryAcquireInstanceLock() {
    try {
        if (fs.existsSync(SINGLE_INSTANCE_LOCK)) {
            // 检查锁文件是否还属于活跃进程
            const lockPid = fs.readFileSync(SINGLE_INSTANCE_LOCK, 'utf8').trim();
            if (lockPid) {
                try {
                    // 检测进程是否存在 (macOS/Linux)
                    process.kill(parseInt(lockPid), 0);
                    // 进程还在，不能启动
                    console.error('[ERROR] 检测到另一个 OSCscript 实例正在运行');
                    return false;
                } catch (e) {
                    // 进程不存在，可以删除旧锁
                    console.log('[INFO] 清理旧的实例锁');
                    fs.unlinkSync(SINGLE_INSTANCE_LOCK);
                }
            }
        }
        // 创建锁
        fs.writeFileSync(SINGLE_INSTANCE_LOCK, String(process.pid));
        // 确保进程退出时删除锁
        process.on('exit', () => {
            try {
                if (fs.existsSync(SINGLE_INSTANCE_LOCK)) {
                    fs.unlinkSync(SINGLE_INSTANCE_LOCK);
                }
            } catch (e) {}
        });
        return true;
    } catch (e) {
        console.error('[ERROR] 获取实例锁失败: ' + e.message);
        return true; // 失败时也允许继续启动
    }
}
if (!tryAcquireInstanceLock()) {
    console.error('[ERROR] 检测到另一个 OSCscript 实例正在运行，即将退出...');
    setTimeout(() => process.exit(1), 2000);
    return;
}

function killStaleForwarderProcesses() {
    try {
        const out = execSync('ps aux | grep "device-manager.js" | grep -v grep | awk \'{print $2}\'', { encoding: 'utf8' });
        const pids = out.trim().split('\n').filter(p => p && p !== String(process.pid));
        if (pids.length > 0) {
            log('INFO', `清理残留转发器进程: ${pids.join(', ')}`);
            pids.forEach(pid => {
                try { execSync(`kill -9 ${pid} 2>/dev/null`); } catch {}
            });
        }
    } catch (e) {}
}

function cleanPorts() {
    const ports = [actualAPI_PORT, actualWS_PORT, 53010, 53001, 53011, 53012, 8777, 8888];
    ports.forEach(p => killProcessOnPort(p));
    log('INFO', '端口清理完成 (已跳过53000)');
}

function clearDeviceList() {
    try {
        const newStatus = { connected: false, workspace: '', devices: [], mainDeviceId: null, needPassword: false };
        if (fs.existsSync(STATUS_FILE)) {
            const oldStatus = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8'));
            newStatus.mainDeviceId = oldStatus.mainDeviceId || null;
            if (oldStatus.ecgEnabled !== undefined) newStatus.ecgEnabled = oldStatus.ecgEnabled;
        }
        fs.writeFileSync(STATUS_FILE + '.tmp', JSON.stringify(newStatus));
        fs.renameSync(STATUS_FILE + '.tmp', STATUS_FILE);
        log('INFO', '已清空设备列表，保留主设备ID及ECG设置');
    } catch (e) {
        log('ERROR', '清空设备列表失败: ' + e.message);
    }
}

function decryptEncPayload(encData) {
    if (!encData || !encData.iv || !encData.ciphertext || !encData.authTag) {
        return encData;
    }
    let key;
    if (encData.perEncSalt && encData._encVersion >= 3) {
        key = deriveEncKey(encData.perEncSalt);
    } else {
        key = getLegacyEncKey();
    }
    return decryptData(encData, key);
}

function decryptAndVerify(filePath) {
    const content = fs.readFileSync(filePath, 'utf8');
    const encData = JSON.parse(content);

    if (!encData.signature) {
        throw new Error('缺少签名');
    }

    const sigData = { ...encData };
    delete sigData.signature;

    if (!utilsVerifySignature(sigData, encData.signature)) {
        throw new Error('签名验证失败');
    }

    return decryptEncPayload(encData);
}

function checkOSCExists() { if (!fs.existsSync(OSC_ENTRY)) throw new Error(`未找到 OSC 无头版，请放置在 ${OSC_DIR}`); }

function getMachineIdHash() { return machineIdSync(); }

function getLicenseLevel() {
    if (!trialManager) {
        trialManager = new TrialManager(TRIAL_PATH);
        console.log('[授权诊断] TrialManager 初始化, 路径:', TRIAL_PATH);
    }

    // 时钟防篡改检测：如果时钟被回退，强制 free
    if (oscshield.runSecurityScan().clockTampered) {
        console.warn('[授权诊断] 检测到时钟篡改，强制 free');
        return 'free';
    }

    const trialActive = trialManager.isTrialActive();
    console.log('[授权诊断] 试用活跃:', trialActive);

    if (trialActive) {
        return 'pro';
    }

    const appAuth = licenseManager.loadAppAuth();
    console.log('[授权诊断] AppAuth:', appAuth ? appAuth.type : 'null');
    if (appAuth) {
        return appAuth.type;
    }

    const hasActivated = activationManager.hasActivatedCompleteEnc();
    console.log('[授权诊断] 已激活(.enc):', hasActivated);
    if (hasActivated) {
        return 'basic';
    }

    console.log('[授权诊断] 无有效授权, 返回 free');
    return 'free';
}
function listConfigs() {
    if (!fs.existsSync(CONFIGS_DIR)) return [];
    const files = fs.readdirSync(CONFIGS_DIR).filter(f => f.endsWith('.enc'));
    const valid = [];
    for (const f of files) {
        const fullPath = path.join(CONFIGS_DIR, f);
        try {
            const encContent = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
            if (!encContent._oscscript && !encContent.version) continue;
            if (!encContent.title) continue;

            let authorized = false;
            let decryptFailed = false;
            let needsActivation = false;

            if (encContent.edition === 'free') {
                authorized = true;
            } else if (encContent.edition === 'complete') {
                if (activationManager.isEncActivated(encContent.encId)) {
                    authorized = true;
                    needsActivation = false;
                } else {
                    needsActivation = true;
                    // 预制ENC的特殊规则：有Basic/Pro授权则自动激活
                    if (encContent.isPreBundled && (licenseManager.isBasic() || licenseManager.isPro())) {
                        authorized = true;
                        needsActivation = false;
                    }
                    // 预制ENC的特殊规则：本机激活了任意Complete enc也自动激活
                    else if (encContent.isPreBundled && activationManager.hasActivatedCompleteEnc()) {
                        authorized = true;
                        needsActivation = false;
                    }
                    // 试用期间，预制ENC可使用
                    else if (encContent.isPreBundled && encContent.trialIncluded) {
                        if (!trialManager) {
                            trialManager = new TrialManager(TRIAL_PATH);
                        }
                        if (trialManager.isTrialActive()) {
                            authorized = true;
                            needsActivation = false;
                        }
                    }
                }
            }

            valid.push({
                id: f,
                title: encContent.title,
                edition: encContent.edition,
                encId: encContent.encId,
                isPreBundled: encContent.isPreBundled,
                path: fullPath,
                authorized,
                decryptFailed,
                needsActivation,
                payload: encContent
            });
        } catch (e) {
            log('ERROR', `加载配置文件失败 ${f}: ${e.message}`);
        }
    }
    valid.sort((a, b) => {
        if (a.edition === 'complete' && b.edition !== 'complete') return -1;
        if (a.edition !== 'complete' && b.edition === 'complete') return 1;
        return 0;
    });
    return valid;
}
function generateUnauthDat() {
    const machineIdHash = getMachineIdHash();
    const encodedId = Buffer.from(machineIdHash).toString('base64');
    const macs = [];
    const net = os.networkInterfaces();
    for (const name in net) for (const iface of net[name]) if (iface.mac && iface.mac !== '00:00:00:00:00:00') macs.push(iface.mac);
    const desktop = path.join(os.homedir(), 'Desktop');
    const timestamp = Date.now();
    const fileName = `sys_${timestamp}.dat`;
    const filePath = path.join(desktop, fileName);
    const content = ["# System Diagnostic Dump", `# Generated: ${new Date().toISOString()}`, `# Version: 2.0.${timestamp % 10000}`, "Checksum: " + crypto.randomBytes(8).toString('hex'), "// --------------------", "[System Information]", `Hostname: ${os.hostname()}`, `Platform: ${os.platform()} ${os.release()}`, `CPU: ${os.cpus()[0]?.model || 'Unknown'}`, `Memory: ${Math.round(os.totalmem()/1024**3)} GB`, "", "[Network Interfaces]", ...macs.map(m => `  MAC: ${m}`), `\nError: ${encodedId}\n`, crypto.randomBytes(32).toString('hex'), "# End of record"].join('\n');
    fs.writeFileSync(filePath, content, 'utf8');
    return fileName;
}
function checkWebPasswordFile() {
    try { if (fs.existsSync(AUTH_FILE)) { const [u,p] = fs.readFileSync(AUTH_FILE, 'utf8').trim().split(':'); return !!(u && p); } } catch {}
    return false;
}
function stopAllOSC() {
    const toKill = [...oscProcesses];
    oscProcesses = [];
    currentConfig = null;
    
    // 发送disconnectAll给转发器，立即更新前端状态
    sendToForwarder({ command: 'disconnectAll' });
    
    toKill.forEach(p => { try { p.kill('SIGTERM'); } catch {} });
    setTimeout(() => {
        toKill.forEach(p => { try { p.kill('SIGKILL'); } catch {} });
    }, 1000);
}

function getLocalIPs() {
    const ips = ['127.0.0.1'];
    const interfaces = os.networkInterfaces();
    for (const name in interfaces) {
        for (const iface of interfaces[name]) {
            if (iface.family === 'IPv4') ips.push(iface.address);
        }
    }
    return ips;
}
function isLocalIP(ip) { return getLocalIPs().includes(ip); }

// 转发器自动重启配置（D009）
let forwarderRestartCount = 0;
const MAX_FORWARDER_RESTARTS = 5;
const FORWARDER_RESTART_DELAY = 3000;
let isShuttingDown = false;
let userStoppedOSC = false;
let stdoutBuffer = '';

function startForwarder() {
    if (forwarderProcess) {
        if (forwarderProcess.killed || forwarderProcess.exitCode !== null) {
            forwarderProcess = null;
        } else {
            return;
        }
    }
    const forwarderScript = path.join(BASE_DIR, 'version', featureLevel, 'device-manager.js');
    if (!fs.existsSync(forwarderScript)) { log('ERROR', '未找到 ' + featureLevel + ' 版 device-manager.js'); return; }
    try {
        forwarderProcess = spawn('node', [forwarderScript, '--mode', currentMode], { cwd: BASE_DIR, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
        log('ERROR', `无法启动转发器: ${e.message}`);
        forwarderProcess = null;
        return;
    }

    forwarderProcess.stdout.on('data', (data) => {
        stdoutBuffer += data.toString();
        const lines = stdoutBuffer.split('\n');
        stdoutBuffer = lines.pop() || '';
        lines.forEach(line => {
            if (line.startsWith('EVENT:')) {
                try {
                    const event = JSON.parse(line.substring(6));
                    if (event.type === 'cue_lists') {
                        log('DEBUG', `[stdout] 收到 cue_lists 事件，cues: ${event.data?.length || 0}，JSON大小: ${line.length} 字节`);
                    }
                    broadcastToClients(event);
                    const timestamp = new Date().toISOString();
                    const level = event.level || 'INFO';
                    const message = event.message || (event.type ? `事件: ${event.type}` : JSON.stringify(event));
                    const logEntry = `[${timestamp}] ${level}: [转发器] ${message}`;
                    pushLogWithLimit(encodeLog(logEntry));
                } catch (e) {
                    log('ERROR', `[stdout] JSON解析失败: ${e.message}, 原始数据前100字符: ${line.substring(0, 100)}`);
                }
            } else if (line === 'DEVICE_MANAGER_READY') {
                forwarderReady = true;
                log('INFO', '[转发器] 已就绪，发送暂存命令');
                flushPendingCommands();
            }
        });
    });
    forwarderProcess.stderr.on('data', (data) => { log('ERROR', `[转发器错误] ${data.toString().trim()}`); });
    
    // D009: 添加进程监控和自动重启
    forwarderProcess.on('exit', (code) => {
        log('INFO', `转发器退出，代码 ${code}`);
        forwarderProcess = null;
        forwarderReady = false;
        
        if (isShuttingDown) {
            log('INFO', '转发器已关闭，不进行自动重启');
            return;
        }
        if (userStoppedOSC) {
            log('INFO', '用户已停止OSC服务，不自动重启转发器');
            return;
        }

        if (HOT_STANDBY_ENABLED && promoteStandby()) {
            log('INFO', '[热备] 已切换到备用转发器，无需重启');
            return;
        }
        
        if (forwarderRestartCount >= MAX_FORWARDER_RESTARTS) {
            log('ERROR', `转发器连续重启${forwarderRestartCount}次，停止自动重启，请检查问题`);
            return;
        }
        
        forwarderRestartCount++;
        log('WARN', `转发器意外退出，${FORWARDER_RESTART_DELAY/1000}秒后自动重启 (${forwarderRestartCount}/${MAX_FORWARDER_RESTARTS})`);
        
        setTimeout(() => {
            if (!isShuttingDown && !forwarderProcess) {
                log('INFO', '正在重启转发器...');
                startForwarder();
            }
        }, FORWARDER_RESTART_DELAY);
    });
    
    forwarderRestartCount = 0;  // 成功启动后重置计数
    log('INFO', '转发器子进程已启动');
}

function startStandbyForwarder() {
    if (!HOT_STANDBY_ENABLED) return;
    if (standbyProcess) return;
    if (isFailoverInProgress) return;
    const forwarderScript = path.join(BASE_DIR, 'version', featureLevel, 'device-manager.js');
    if (!fs.existsSync(forwarderScript)) { log('ERROR', '未找到 ' + featureLevel + ' 版 device-manager.js (热备)'); return; }

    standbyProcess = spawn('node', [forwarderScript, '--mode', currentMode, '--standby'], { cwd: BASE_DIR, stdio: ['pipe', 'pipe', 'pipe'] });

    let standbyStdoutBuffer = '';
    standbyProcess.stdout.on('data', (data) => {
        standbyStdoutBuffer += data.toString();
        const lines = standbyStdoutBuffer.split('\n');
        standbyStdoutBuffer = lines.pop() || '';
        lines.forEach(line => {
            if (line.startsWith('EVENT:')) {
                try {
                    const event = JSON.parse(line.substring(6));
                    if (event.type === 'pong') return;
                    log('DEBUG', `[热备] ${event.type}: ${event.message || ''}`);
                } catch (e) {}
            } else if (line === 'DEVICE_MANAGER_READY') {
                standbyReady = true;
                log('INFO', '[热备] 备用转发器已就绪 (待命模式)');
            }
        });
    });
    standbyProcess.stderr.on('data', (data) => { log('WARN', `[热备错误] ${data.toString().trim()}`); });

    standbyProcess.on('exit', (code) => {
        log('INFO', `[热备] 备用转发器退出，代码 ${code}`);
        standbyProcess = null;
        standbyReady = false;
        if (isShuttingDown || isFailoverInProgress) return;
        log('WARN', '[热备] 备用转发器意外退出，3秒后重启');
        setTimeout(() => {
            if (!isShuttingDown && !standbyProcess && !isFailoverInProgress) {
                startStandbyForwarder();
            }
        }, 3000);
    });

    log('INFO', '[热备] 备用转发器子进程已启动');
}

function promoteStandby() {
    if (!standbyProcess || !standbyReady) {
        log('WARN', '[热备] 备用转发器未就绪，无法接管');
        return false;
    }
    isFailoverInProgress = true;
    log('INFO', '[热备] 正在通过 stdin 提升备用转发器为主转发器...');

    if (standbyProcess && standbyProcess.stdin) {
        standbyProcess.stdin.write(JSON.stringify({ command: 'promote' }) + '\n');
    }

    setTimeout(() => {
        forwarderProcess = standbyProcess;
        standbyProcess = null;
        forwarderReady = true;
        standbyReady = false;
        isFailoverInProgress = false;
        forwarderRestartCount = 0;
        log('INFO', '[热备] 备用转发器已接管为主转发器');

        startStandbyForwarder();
    }, 500);

    return true;
}

function replaceDeviceVariables(configObj, devices) {
    const mainDevice = devices.find(d => d.connected) || { ip: '127.0.0.1' };
    const secondaryDevice = devices.filter(d => d.connected)[1] || { ip: '127.0.0.1' };
    const mainIP = mainDevice.ip;
    const secondaryIP = secondaryDevice.ip;
    function traverse(obj) {
        if (typeof obj === 'string') return obj.replace(/{main}/g, mainIP).replace(/{secondary}/g, secondaryIP);
        if (Array.isArray(obj)) return obj.map(item => traverse(item));
        if (obj && typeof obj === 'object') { const newObj = {}; for (const key in obj) newObj[key] = traverse(obj[key]); return newObj; }
        return obj;
    }
    return traverse(configObj);
}

const DEVICE_SETTINGS_FILE = path.join(USER_OSC_DIR, 'device_settings.json');
function loadDeviceSettings() {
    try {
        if (fs.existsSync(DEVICE_SETTINGS_FILE)) {
            const raw = JSON.parse(fs.readFileSync(DEVICE_SETTINGS_FILE, 'utf8'));
            const decoded = {};
            for (const [id, base64Value] of Object.entries(raw)) {
                try {
                    const jsonStr = Buffer.from(base64Value, 'base64').toString('utf8');
                    decoded[id] = JSON.parse(jsonStr);
                } catch (e) {
                    decoded[id] = { password: '', autoConnect: false };
                }
            }
            return decoded;
        }
    } catch (e) {}
    return {};
}
function saveDeviceSettings(uniqueID, data) {
    const settings = loadDeviceSettings();
    if (data.isMainDevice) {
        for (const id of Object.keys(settings)) {
            if (id !== uniqueID && settings[id].isMainDevice) {
                settings[id].isMainDevice = false;
            }
        }
    }
    settings[uniqueID] = { password: data.password || '', autoConnect: !!data.autoConnect, isMainDevice: !!data.isMainDevice };
    const encoded = {};
    for (const [id, val] of Object.entries(settings)) {
        encoded[id] = Buffer.from(JSON.stringify(val), 'utf8').toString('base64');
    }
    fs.writeFileSync(DEVICE_SETTINGS_FILE + '.tmp', JSON.stringify(encoded, null, 2));
    fs.renameSync(DEVICE_SETTINGS_FILE + '.tmp', DEVICE_SETTINGS_FILE);
}

// 验证 Token 的辅助函数
function isValidAuth(req) {
    const token = req.headers[AUTH_HEADER];
    return token === AUTH_TOKEN;
}

// 验证 WebSocket 连接（通过查询字符串或协议头）
function isValidWebSocketAuth(headers, url) {
    try {
        if (url && url.includes('token=')) {
            const tokenMatch = url.match(/token=([a-f0-9]+)/);
            if (tokenMatch && tokenMatch[1] === AUTH_TOKEN) {
                return true;
            }
        }
        if (headers[AUTH_HEADER] && headers[AUTH_HEADER] === AUTH_TOKEN) {
            return true;
        }
    } catch (e) {}
    return false;
}

// ========== 修复 S012: 子进程命令白名单验证 ==========
const ALLOWED_COMMANDS = ['scan', 'setMainDevice', 'connectDevice', 'disconnectDevice', 'setMode', 'shutdown', 'disconnectAll'];

function isAllowedCommand(cmd) {
    return cmd && ALLOWED_COMMANDS.includes(cmd);
}

function sendToForwarder(cmd) {
    if (typeof cmd === 'string') {
        cmd = JSON.parse(cmd);
    }
    if (!isAllowedCommand(cmd.command)) {
        logWarn(`[安全] 拒绝非法命令: ${cmd.command}`);
        return false;
    }
    if (forwarderProcess && forwarderProcess.stdin) {
        forwarderProcess.stdin.write(JSON.stringify(cmd) + '\n');
        return true;
    }
    if (!forwarderReady) {
        pendingForwarderCommands.push(cmd);
        log('INFO', `[转发器] 命令暂存等待就绪: ${cmd.command}`);
        return true;
    }
    return false;
}

function flushPendingCommands() {
    if (pendingForwarderCommands.length > 0) {
        log('INFO', `[转发器] 发送暂存的 ${pendingForwarderCommands.length} 个命令`);
        pendingForwarderCommands.forEach(cmd => {
            if (forwarderProcess && forwarderProcess.stdin) {
                forwarderProcess.stdin.write(JSON.stringify(cmd) + '\n');
            }
        });
        pendingForwarderCommands = [];
    }
}

// ========== 修复 S013: API 速率限制 ==========
const RATE_LIMITS = {
    '/api/scan': { max: 1, perWindow: 5000 },
    '/api/connect-device': { max: 3, perWindow: 2000 },
    '/api/disconnect-device': { max: 3, perWindow: 2000 },
    '/api/start': { max: 1, perWindow: 3000 },
    '/api/stop': { max: 1, perWindow: 3000 },
    '/api/trial/activate': { max: 2, perWindow: 60000 },
    '/api/trial/reset': { max: 1, perWindow: 30000 },
    '/api/license/activate': { max: 3, perWindow: 60000 },
    '/api/enc/activate': { max: 5, perWindow: 60000 },
    '*': { max: 30, perWindow: 1000 }
};

const rateLimitMap = new Map();

function checkRateLimit(path, ip) {
    const limit = RATE_LIMITS[path] || RATE_LIMITS['*'];
    const key = `${ip}-${path}`;
    const now = Date.now();
    
    if (!rateLimitMap.has(key)) {
        rateLimitMap.set(key, []);
    }
    
    const timestamps = rateLimitMap.get(key);
    const windowStart = now - limit.perWindow;
    
    while (timestamps.length > 0 && timestamps[0] < windowStart) {
        timestamps.shift();
    }
    
    if (timestamps.length >= limit.max) {
        return false;
    }
    
    timestamps.push(now);
    return true;
}

// ====== 安全扫描 ======
(function securityScan() {
    console.log('[Security] 启动安全扫描...');
    const scan = oscshield.runSecurityScan();
    console.log('[Security] Frida inline hook:', scan.frida ? '检测到!' : '安全');
    console.log('[Security] Frida 文件:', scan.fridaFiles ? '检测到!' : '安全');
    console.log('[Security] DYLD注入:', scan.dyld ? '检测到!' : '安全');
    console.log('[Security] 调试器:', scan.ptrace ? '检测到!' : '安全');
    console.log('[Security] 代码完整性:', scan.codeIntact ? '完整' : '被篡改!');
    console.log('[Security] 时钟篡改:', scan.clockTampered ? '检测到!' : '安全');
    console.log('[Security] 启动时间:', new Date(scan.bootTime * 1000).toISOString());
    console.log('[Security] 综合状态:', scan.safe ? '通过' : '有风险');

    if (scan.frida || scan.fridaFiles) {
        console.warn('[Security] 检测到 Frida 相关组件');
    }
    if (scan.ptrace) {
        console.warn('[Security] 检测到调试器附加');
    }
    if (!scan.codeIntact) {
        console.error('[Security] 关键代码被篡改');
    }
    if (scan.clockTampered) {
        console.error('[Security] 系统时钟异常');
    }
})();

// 定期安全重新扫描 (每 5 分钟)
setInterval(() => {
    const scan = oscshield.runSecurityScan();
    if (!scan.safe) {
        logWarn(`[Security] 定期扫描发现问题: frida=${scan.frida}, dyld=${scan.dyld}, ptrace=${scan.ptrace}, fridaFiles=${scan.fridaFiles}, codeIntact=${scan.codeIntact}, clockTampered=${scan.clockTampered}`);
        broadcastToClients({
            type: 'security_alert',
            scan: {
                frida: scan.frida,
                dyld: scan.dyld,
                ptrace: scan.ptrace,
                fridaFiles: scan.fridaFiles,
                codeIntact: scan.codeIntact,
                clockTampered: scan.clockTampered
            }
        });
    }
}, 300000);

const server = http.createServer(async (req, res) => {
    // 修复 S008：只允许本机访问 CORS
    const origin = req.headers.origin;
    const allowedOrigins = ['http://localhost', 'http://127.0.0.1', 'http://localhost:' + actualAPI_PORT, 'http://127.0.0.1:' + actualAPI_PORT];
    if (origin && allowedOrigins.some(o => origin.startsWith(o))) {
        res.setHeader('Access-Control-Allow-Origin', origin);
    } else {
        // 只允许本机源，其他的不放行或者放*但仅用于本机访问
        res.setHeader('Access-Control-Allow-Origin', 'http://localhost:' + actualAPI_PORT);
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    
    // 验证 Host 头，只允许本机访问（增强 S008）
    const host = req.headers.host;
    if (host && !host.startsWith('localhost:') && !host.startsWith('127.0.0.1:')) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        return res.end('Access Denied');
    }
    if (req.method === 'OPTIONS') return res.writeHead(200).end();

    const parsed = url.parse(req.url, true);
    const pathname = parsed.pathname;

    if (req.method === 'GET' && !pathname.startsWith('/api/')) {
        let filePath = path.join(BASE_DIR, pathname);
        if (pathname.startsWith('/img/')) {
            if (pathname === '/img/SOS.png') {
                // SOS.png 从应用目录读取
                filePath = path.join(BASE_DIR, pathname);
            } else {
                // 其他 img 优先从用户 OSC 目录读取
                const userImgPath = path.join(USER_OSC_DIR, pathname);
                if (fs.existsSync(userImgPath)) {
                    filePath = userImgPath;
                } else {
                    filePath = path.join(BASE_DIR, pathname);
                }
            }
        }
        
        // ======== 修复 S001: 路径穿越验证 ========
        if (!isSafePath(filePath, ALLOWED_DIRS)) {
            logWarn(`[安全] 阻止了不安全的路径访问: ${filePath}`);
            res.writeHead(403);
            return res.end();
        }
        
        const ext = path.extname(filePath).toLowerCase();
        const mimeTypes = {
            '.html': 'text/html',
            '.css': 'text/css',
            '.js': 'application/javascript',
            '.json': 'application/json',
            '.png': 'image/png',
            '.jpg': 'image/jpeg',
            '.svg': 'image/svg+xml'
        };
        const mime = mimeTypes[ext] || 'application/octet-stream';
        try {
            if (fs.existsSync(filePath)) {
                // 如果是 index.html，注入 Token
                if (ext === '.html' && pathname.includes('/index') && pathname.endsWith('.html')) {
                    const htmlContent = fs.readFileSync(filePath, 'utf8');
                    // 在 <head> 标签后面或前面注入脚本
                    const injectedHTML = htmlContent.replace(
                        '<head>',
                        `<head>
    <script>
        window.OSCS_TOKEN = '${AUTH_TOKEN}';
        window.OSCS_ACTUAL_API_PORT = ${actualAPI_PORT};
        window.OSCS_ACTUAL_WS_PORT = ${actualWS_PORT};
    </script>`
                    );
                    res.writeHead(200, {
                        'Content-Type': 'text/html',
                        'Content-Security-Policy': "default-src 'self' 'unsafe-inline' 'unsafe-eval' http://127.0.0.1:* http://localhost:*; img-src 'self' data:; connect-src 'self' http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:*;"
                    });
                    return res.end(injectedHTML);
                }
                // 其他文件正常返回
                res.writeHead(200, { 'Content-Type': mime });
                return res.end(fs.readFileSync(filePath));
            }
        } catch (e) {}
        res.writeHead(404);
        return res.end();
    }

    // 无需认证的API - 获取机器指纹
    if (pathname === '/api/fingerprint' && req.method === 'GET') {
        if (!isValidAuth(req)) {
            res.writeHead(401);
            return res.end(JSON.stringify({ error: 'Unauthorized' }));
        }
        try {
            const fp = getMachineFingerprint();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ fingerprint: fp }));
        } catch (e) {
            res.writeHead(500);
            return res.end(JSON.stringify({ error: e.message }));
        }
    }

    // 无需认证的API - 授权信息导出
    if (pathname === '/api/license/export' && req.method === 'GET') {
        if (!isValidAuth(req)) {
            res.writeHead(401);
            return res.end(JSON.stringify({ error: 'Unauthorized' }));
        }
        try {
            const systemInfo = getSystemInfo();
            const auth = licenseManager.loadAppAuth();
            
            const exportData = {
                system: {
                    machineId: systemInfo.machineId,
                    machineModel: systemInfo.machineModel,
                    cpuType: systemInfo.cpuType,
                    totalMemory: systemInfo.totalMemory,
                    diskSize: systemInfo.diskSize,
                    systemVersion: systemInfo.systemVersion,
                    serialNumber: systemInfo.serialNumber,
                    fingerprint: systemInfo.fingerprint
                },
                license: auth ? {
                    type: auth.type,
                    activatedAt: auth.activatedAt
                } : null
            };
            
            const encryptedData = encryptWithPublicKey(exportData);
            
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ info: JSON.stringify(encryptedData), encrypted: true }));
        } catch (e) {
            res.writeHead(500);
            return res.end(JSON.stringify({ error: e.message }));
        }
    }

    // 无需认证的API - ENC激活信息导出
    if (pathname === '/api/enc/export-info' && req.method === 'POST') {
        if (!isValidAuth(req)) {
            res.writeHead(401);
            return res.end(JSON.stringify({ error: 'Unauthorized' }));
        }
        let body = '';
        req.on('data', c => body += c);
        req.on('end', () => {
            try {
                const { encId, title } = JSON.parse(body);
                const systemInfo = getSystemInfo();
                
                const exportData = {
                    system: {
                        machineId: systemInfo.machineId,
                        machineModel: systemInfo.machineModel,
                        cpuType: systemInfo.cpuType,
                        totalMemory: systemInfo.totalMemory,
                        diskSize: systemInfo.diskSize,
                        systemVersion: systemInfo.systemVersion,
                        serialNumber: systemInfo.serialNumber,
                        fingerprint: systemInfo.fingerprint
                    },
                    enc: {
                        encId: encId,
                        title: title
                    }
                };
                
                const encryptedData = encryptWithPublicKey(exportData);
                
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ info: JSON.stringify(encryptedData), encrypted: true }));
            } catch (e) {
                res.writeHead(500);
                return res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }

    // 无需认证的API - 重置试用状态
    if (pathname === '/api/trial/reset' && req.method === 'POST') {
        if (!isValidAuth(req)) {
            res.writeHead(401);
            return res.end(JSON.stringify({ error: 'Unauthorized' }));
        }
        try {
            if (fs.existsSync(TRIAL_PATH)) {
                fs.unlinkSync(TRIAL_PATH);
            }
            if (trialManager) {
                trialManager = null;
            }
            res.writeHead(200);
            return res.end(JSON.stringify({ success: true, message: '试用状态已重置' }));
        } catch (e) {
            res.writeHead(500);
            return res.end(JSON.stringify({ success: false, error: e.message }));
        }
    }

    // 服务端配置 API (第八项：后期服务端搭建好后直接可用)
    if (pathname === '/api/server/config' && req.method === 'GET') {
        if (!isValidAuth(req)) {
            res.writeHead(401);
            return res.end(JSON.stringify({ error: 'Unauthorized' }));
        }
        try {
            const url = getServerUrl();
            res.writeHead(200);
            return res.end(JSON.stringify({ configured: !!url, serverUrl: url || null }));
        } catch (e) {
            res.writeHead(500);
            return res.end(JSON.stringify({ error: e.message }));
        }
    }

    if (pathname === '/api/server/config' && req.method === 'POST') {
        if (!isValidAuth(req)) {
            res.writeHead(401);
            return res.end(JSON.stringify({ error: 'Unauthorized' }));
        }
        let body = '';
        req.on('data', c => body += c);
        req.on('end', () => {
            try {
                const { serverUrl } = JSON.parse(body);
                if (!serverUrl || !serverUrl.startsWith('https://')) {
                    res.writeHead(400);
                    return res.end(JSON.stringify({ error: 'serverUrl 必须以 https:// 开头' }));
                }
                setServerUrl(serverUrl);
                res.writeHead(200);
                return res.end(JSON.stringify({ success: true, serverUrl }));
            } catch (e) {
                res.writeHead(500);
                return res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }

    // 试用激活 — 本地试用（服务器就绪后删除此段，切换到 /api/trial/activate）
    if (pathname === '/api/trial/start' && req.method === 'POST') {
        if (!isValidAuth(req)) {
            res.writeHead(401);
            return res.end(JSON.stringify({ error: 'Unauthorized' }));
        }
        try {
            if (!trialManager) {
                trialManager = new TrialManager(TRIAL_PATH);
            }
            const result = trialManager.activateLocalTrial(7);
            if (result.ok) {
                featureLevel = 'pro';
                res.writeHead(200);
                return res.end(JSON.stringify({
                    success: true,
                    expiresAt: result.expiresAt,
                    remainingMs: result.remainingMs
                }));
            } else {
                res.writeHead(400);
                return res.end(JSON.stringify({ error: result.error }));
            }
        } catch (e) {
            res.writeHead(500);
            return res.end(JSON.stringify({ error: e.message }));
        }
    }

	// 试用激活 — 服务端签发 token
    if (pathname === '/api/trial/activate' && req.method === 'POST') {
        if (!isValidAuth(req)) {
            res.writeHead(401);
            return res.end(JSON.stringify({ error: 'Unauthorized' }));
        }
        let body = '';
        req.on('data', c => body += c);
        req.on('end', () => {
            try {
                const { token } = JSON.parse(body);
                if (!token) {
                    res.writeHead(400);
                    return res.end(JSON.stringify({ error: '缺少 token' }));
                }
                if (!trialManager) {
                    trialManager = new TrialManager(TRIAL_PATH);
                }
                const result = trialManager.activateTrial(token);
                if (result.ok) {
                    res.writeHead(200);
                    return res.end(JSON.stringify({
                        success: true,
                        expiresAt: result.expiresAt,
                        remainingMs: result.remainingMs
                    }));
                } else {
                    res.writeHead(400);
                    return res.end(JSON.stringify({ error: result.error }));
                }
            } catch (e) {
                res.writeHead(500);
                return res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }

    // ====== NAS 内部接口（独立 Token 认证，不经过统一 auth） ======

    function checkInternalAuth(req) {
        const auth = req.headers['x-internal-token'] || '';
        return auth === INTERNAL_TOKEN;
    }

    // NAS 拉取待签名请求
    if (pathname === '/internal/pending' && req.method === 'GET') {
        if (!checkInternalAuth(req)) {
            res.writeHead(403);
            return res.end(JSON.stringify({ error: 'Forbidden' }));
        }
        try {
            const files = fs.readdirSync(PENDING_DIR)
                .filter(f => f.endsWith('.json'))
                .slice(0, 50);
            const requests = files.map(f => {
                const data = JSON.parse(fs.readFileSync(path.join(PENDING_DIR, f), 'utf8'));
                return { id: f.replace('.json', ''), ...data };
            });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify(requests));
        } catch (e) {
            res.writeHead(500);
            return res.end(JSON.stringify({ error: e.message }));
        }
    }

    // NAS 推送签名结果 + 拉取单个文件
    if (pathname.startsWith('/internal/signed')) {
        if (!checkInternalAuth(req)) {
            res.writeHead(403);
            return res.end(JSON.stringify({ error: 'Forbidden' }));
        }

        if (req.method === 'POST') {
            // 推送签名结果
            let body = '';
            req.on('data', c => body += c);
            req.on('end', () => {
                try {
                    const { id, token, activationCode } = JSON.parse(body);
                    const signedData = { id, token, activationCode, signedAt: Date.now() };
                    fs.writeFileSync(path.join(SIGNED_DIR, id + '.json'), JSON.stringify(signedData));
                    const pendingFile = path.join(PENDING_DIR, id + '.json');
                    if (fs.existsSync(pendingFile)) fs.unlinkSync(pendingFile);
                    res.writeHead(200);
                    res.end(JSON.stringify({ ok: true }));
                } catch (e) {
                    res.writeHead(400);
                    res.end(JSON.stringify({ error: e.message }));
                }
            });
            return;
        }

        if (req.method === 'GET') {
            // 拉取目录文件清单或单个文件
            const subPath = pathname.replace('/internal/signed', '') || '/';
            const listParam = new URL(req.url, 'http://x').searchParams.get('list');

            if (listParam === 'true') {
                const files = fs.readdirSync(SIGNED_DIR)
                    .filter(f => f.endsWith('.json'))
                    .map(f => {
                        const stat = fs.statSync(path.join(SIGNED_DIR, f));
                        return { name: f, mtime: stat.mtimeMs };
                    });
                return res.end(JSON.stringify({ files }));
            }

            const filename = path.basename(subPath);
            if (filename && fs.existsSync(path.join(SIGNED_DIR, filename))) {
                const content = fs.readFileSync(path.join(SIGNED_DIR, filename), 'utf8');
                const hash = crypto.createHash('sha256').update(content).digest('hex');
                return res.end(JSON.stringify({ content, hash }));
            }
            res.writeHead(404);
            return res.end(JSON.stringify({ error: 'Not found' }));
        }
    }

    // ====== 公开接口：用户试用请求与结果查询 ======

    if (pathname === '/api/trial/request' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', () => {
            try {
                const { fingerprint } = JSON.parse(body);
                if (!fingerprint) {
                    res.writeHead(400);
                    return res.end(JSON.stringify({ error: 'fingerprint 不能为空' }));
                }
                const id = crypto.randomUUID();
                fs.writeFileSync(path.join(PENDING_DIR, id + '.json'), JSON.stringify({
                    type: 'trial',
                    fingerprint,
                    requestedAt: Date.now()
                }));
                res.writeHead(200);
                res.end(JSON.stringify({
                    id,
                    message: '请求已提交，请稍后查询',
                    pollUrl: '/api/trial/result?id=' + id
                }));
            } catch (e) {
                res.writeHead(400);
                res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }

    if (pathname === '/api/trial/result' && req.method === 'GET') {
        const id = new URL(req.url, 'http://x').searchParams.get('id');
        if (!id) {
            res.writeHead(400);
            return res.end(JSON.stringify({ error: 'id 不能为空' }));
        }
        const signedFile = path.join(SIGNED_DIR, id + '.json');
        if (fs.existsSync(signedFile)) {
            const data = JSON.parse(fs.readFileSync(signedFile, 'utf8'));
            fs.unlinkSync(signedFile);
            res.writeHead(200);
            res.end(JSON.stringify({ ready: true, token: data.token }));
        } else if (fs.existsSync(path.join(PENDING_DIR, id + '.json'))) {
            res.writeHead(200);
            res.end(JSON.stringify({ ready: false, message: '等待签名中' }));
        } else {
            res.writeHead(404);
            res.end(JSON.stringify({ ready: false, error: '请求已过期或不存在' }));
        }
        return;
    }

    // API 路由 - 先验证 Token
    if (!isValidAuth(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Unauthorized' }));
    }

    // 速率限制检查（S013）
    const clientIP = req.socket.remoteAddress || '127.0.0.1';
    if (!checkRateLimit(pathname, clientIP)) {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Too Many Requests' }));
    }

    if (pathname === '/api/device-icons') {
        try {
            const configPath = path.join(USER_OSC_DIR, 'device-icons.json');
            if (fs.existsSync(configPath)) {
                const iconsConfig = fs.readFileSync(configPath, 'utf8');
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(iconsConfig);
            }
        } catch (e) {}
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end('[]');
    }

    if (pathname === '/api/license') {
        // 先用伪证书快速返回，避免UI闪烁
        const responseLevel = featureLevel;
        
        setTimeout(() => {
            try {
                const realLevel = getLicenseLevel();
                if (realLevel !== featureLevel) {
                    featureLevel = realLevel;
                    log('INFO', `授权等级已更新为: ${realLevel}`);
                }
            } catch (e) {
                log('ERROR', `异步更新授权等级失败: ${e.message}`);
            }
        }, 100);
        
        let trialInfo = null;
        if (!trialManager) {
            trialManager = new TrialManager(TRIAL_PATH);
        }
        const trial = trialManager.getTrialInfo();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
            featureLevel: responseLevel,
            trialActive: trial.isActive,
            remainingDays: trial.remainingDays,
            remainingHours: trial.remainingHours
        }));
    }
    if (pathname === '/api/list') {
        const configs = listConfigs();
        const mapped = configs.map(c => ({
            id: c.id,
            title: c.title + (c.edition === 'free' ? '【Free】' : (c.needsActivation ? '【未激活】' : '')),
            edition: c.edition,
            encId: c.encId,
            isPreBundled: c.isPreBundled,
            needsActivation: c.needsActivation,
            decryptFailed: c.decryptFailed
        }));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(mapped));
    }
    if (pathname === '/api/delete-config' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', () => {
            try {
                const data = JSON.parse(body);
                const configs = listConfigs();
                const config = configs.find(c => c.id === data.id);
                
                if (!config) {
                    res.writeHead(404);
                    return res.end(JSON.stringify({ success: false, error: '配置不存在' }));
                }
                
                if (config.isPreBundled && !config.needsActivation) {
                    res.writeHead(403);
                    return res.end(JSON.stringify({ success: false, error: '已激活的内置配置不可删除' }));
                }
                
                if (config.edition !== 'free' && !config.needsActivation) {
                    res.writeHead(403);
                    return res.end(JSON.stringify({ success: false, error: '已激活Pro配置不可删除' }));
                }
                
                const configPath = path.join(CONFIGS_DIR, config.id);
                if (fs.existsSync(configPath)) {
                    fs.unlinkSync(configPath);
                }
                
                res.writeHead(200);
                res.end(JSON.stringify({ success: true }));
            } catch (e) {
                res.writeHead(500);
                res.end(JSON.stringify({ success: false, error: e.message }));
            }
        });
        return;
    }
    if (pathname === '/api/status') {
        const running = oscProcesses.length > 0;
        let qlabConnected = false, workspace = '', needPassword = false, devices = [], mainDeviceId = null, ecgEnabled = true;
        try {
            const stat = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8'));
            qlabConnected = stat.connected || false;
            workspace = stat.workspace || '';
            needPassword = stat.needPassword || false;
            devices = (stat.devices || []).map(d => ({ ...d, isLocal: isLocalIP(d.ip) }));
            mainDeviceId = stat.mainDeviceId || null;
            ecgEnabled = stat.ecgEnabled !== undefined ? stat.ecgEnabled : true;
            if (featureLevel !== 'pro') {
                devices = devices.filter(d => d.isLocal);
            }
        } catch (e) {}
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ running, config: currentConfig?.title || null, mode: currentMode, qlabConnected, workspace, needPassword, devices, mainDeviceId, ecgEnabled }));
    }
    if (pathname === '/api/generate-auth') {
        try {
            res.writeHead(200);
            res.end(JSON.stringify({ success: true, file: generateUnauthDat() }));
        } catch (e) {
            res.writeHead(500);
            res.end(JSON.stringify({ error: e.message }));
        }
        return;
    }
    if (pathname === '/api/check-web-password') { return res.end(JSON.stringify({ exists: checkWebPasswordFile() })); }
    if (pathname === '/api/set-web-password') { let body = ''; req.on('data', c => body += c); req.on('end', () => { try { const { username, password } = JSON.parse(body); const oscDir = path.join(os.homedir(), 'Documents', 'OSC'); if (!fs.existsSync(oscDir)) fs.mkdirSync(oscDir, { recursive: true }); fs.writeFileSync(AUTH_FILE, `${username}:${password}`, 'utf8'); res.writeHead(200); res.end(JSON.stringify({ success: true })); } catch (e) { res.writeHead(500); res.end(JSON.stringify({ error: e.message })); } }); return; }
    if (pathname === '/api/delete-web-password' && req.method === 'POST') {
        try {
            fs.writeFileSync(AUTH_FILE, '', 'utf8');
            res.writeHead(200);
            res.end(JSON.stringify({ success: true }));
        } catch (e) {
            res.writeHead(500);
            res.end(JSON.stringify({ error: e.message }));
        }
        return;
    }
    if (pathname === '/api/scan' && req.method === 'GET') {
        sendToForwarder({ command: 'scan' }); res.writeHead(200); res.end(JSON.stringify({ success: true })); return;
    }
    if (pathname === '/api/set-qlab-password') { res.writeHead(200); res.end(JSON.stringify({ success: true })); return; }
    if (pathname === '/api/set-main-device' && req.method === 'POST') {
        let body = ''; req.on('data', c => body += c); req.on('end', () => {
            try { const { uniqueID } = JSON.parse(body); sendToForwarder({ command: 'setMainDevice', uniqueID }); res.writeHead(200); res.end(JSON.stringify({ success: true })); } catch { res.writeHead(500); res.end(); }
        }); return;
    }
    if (pathname === '/api/connect-device' && req.method === 'POST') {
        let body = ''; req.on('data', c => body += c); req.on('end', () => {
            try {
                const { uniqueID, password } = JSON.parse(body);
                const cmd = { command: 'connectDevice', uniqueID };
                cmd.password = password !== undefined ? password : '';
                sendToForwarder(cmd);
                res.writeHead(200); res.end(JSON.stringify({ success: true }));
            } catch { res.writeHead(500); res.end(); }
        }); return;
    }
    if (pathname === '/api/disconnect-device' && req.method === 'POST') {
        let body = ''; req.on('data', c => body += c); req.on('end', () => {
            try { const { uniqueID } = JSON.parse(body); sendToForwarder({ command: 'disconnectDevice', uniqueID }); res.writeHead(200); res.end(JSON.stringify({ success: true })); } catch { res.writeHead(500); res.end(); }
        }); return;
    }
    if (pathname === '/api/device-settings' && req.method === 'GET') {
        const uniqueID = parsed.query.uniqueID;
        const settings = loadDeviceSettings();
        const data = settings[uniqueID] || { password: '', autoConnect: false };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(data));
    }
    if (pathname === '/api/device-settings' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', () => {
            try {
                const { uniqueID, password, autoConnect, isMainDevice } = JSON.parse(body);
                saveDeviceSettings(uniqueID, { password, autoConnect, isMainDevice });
                res.writeHead(200);
                res.end(JSON.stringify({ success: true }));
            } catch (e) {
                res.writeHead(500);
                res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }
    
    // 心电图设置API
    if (pathname === '/api/ecg-settings') {
        // 获取心电图设置
        if (req.method === 'GET') {
            let ecgEnabled = true;
            try {
                const stat = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8'));
                ecgEnabled = stat.ecgEnabled !== undefined ? stat.ecgEnabled : true;
            } catch (e) {}
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ ecgEnabled }));
        }
        // 保存心电图设置
        else if (req.method === 'POST') {
            let body = '';
            req.on('data', c => body += c);
            req.on('end', () => {
                try {
                    const { ecgEnabled } = JSON.parse(body);
                    let stat = {};
                    try {
                        stat = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8'));
                    } catch (e) {}
                    stat.ecgEnabled = !!ecgEnabled;
                    // B009: 原子写入 - 先写临时文件再 rename
                    const tempFile = STATUS_FILE + '.tmp';
                    fs.writeFileSync(tempFile, JSON.stringify(stat, null, 2), 'utf8');
                    fs.renameSync(tempFile, STATUS_FILE);
                    res.writeHead(200);
                    res.end(JSON.stringify({ success: true }));
                } catch (e) {
                    res.writeHead(500);
                    res.end(JSON.stringify({ error: e.message }));
                }
            });
            return;
        }
    }

    // 错误日志API - 返回内存中的编码日志
    if (pathname === '/api/error-logs' && req.method === 'GET') {
        try {
            const logContent = memoryLogs.join('\n');
            res.writeHead(200, { 'Content-Type': 'text/plain' });
            res.end(logContent);
        } catch (e) {
            res.writeHead(500);
            res.end(encodeLog(`获取日志失败: ${e.message}`));
        }
        return;
    }

    // 导出完整加密日志API
    if (pathname === '/api/export-log' && req.method === 'GET') {
        try {
            // 1. 系统信息
            const systemInfo = getSystemInfo();
            
            // 2. 当前状态
            const running = oscProcesses.length > 0;
            let qlabConnected = false, workspace = '', devices = [], mainDeviceId = null;
            try {
                const stat = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8'));
                qlabConnected = stat.connected || false;
                workspace = stat.workspace || '';
                devices = stat.devices || [];
                mainDeviceId = stat.mainDeviceId || null;
            } catch (e) {}
            
            // 3. 授权和激活信息
            const appAuth = licenseManager?.loadAppAuth();
            let featureLevel = 'free';
            try {
                featureLevel = licenseManager?.getFeatureLevel(trialManager, activationManager) || 'free';
            } catch (e) {}
            
            // 4. 构建完整日志数据
            const logData = {
                version: '2.0',
                exportTime: new Date().toISOString(),
                system: systemInfo,
                status: {
                    running,
                    config: currentConfig?.title || null,
                    mode: currentMode,
                    qlabConnected,
                    workspace,
                    deviceCount: devices.length,
                    mainDeviceId
                },
                authorization: {
                    level: featureLevel,
                    hasAppAuth: !!appAuth,
                    appAuthType: appAuth?.type || null,
                    hasActivatedEnc: activationManager?.hasActivatedCompleteEnc() || false,
                    trialActive: trialManager?.isTrialActive() || false
                },
                errors: memoryLogs
            };
            
            // 5. 用公钥加密
            const encryptedData = encryptWithPublicKey(logData);
            
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, data: JSON.stringify(encryptedData) }));
        } catch (e) {
            res.writeHead(500);
            res.end(JSON.stringify({ success: false, error: e.message }));
        }
        return;
    }

    if (pathname === '/api/license/activate' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', () => {
            try {
                const { code } = JSON.parse(body);
                const validation = licenseManager.validateAppAuthCode(code);
                if (!validation.valid) {
                    res.writeHead(400);
                    return res.end(JSON.stringify({ success: false, error: validation.error }));
                }
                licenseManager.saveAppAuth(validation.type, code, validation);
                featureLevel = validation.type;
                // 只有激活Pro版时才清除试用期
                if (validation.type === 'pro' && fs.existsSync(TRIAL_PATH)) {
                    fs.unlinkSync(TRIAL_PATH);
                }
                if (validation.type === 'pro' && trialManager) {
                    trialManager = null;
                }
                res.writeHead(200);
                return res.end(JSON.stringify({ success: true, level: validation.type }));
            } catch (e) {
                res.writeHead(500);
                return res.end(JSON.stringify({ success: false, error: e.message }));
            }
        });
        return;
    }

    function getSystemInfo() {
    const info = {};
    try {
        info.machineId = machineIdSync();
        info.platform = os.platform();
        info.arch = os.arch();
        info.release = os.release();
        info.hostname = os.hostname();
        info.totalMemory = os.totalmem();
        info.freeMemory = os.freemem();
        
        if (os.platform() === 'darwin') {
            try {
                info.machineModel = execSync('sysctl -n hw.model').toString().trim();
                info.cpuType = execSync('sysctl -n machdep.cpu.brand_string').toString().trim();
                info.serialNumber = execSync('system_profiler SPHardwareDataType | grep "Serial Number" | awk \'{print $4}\'').toString().trim();
                info.systemVersion = execSync('sw_vers -productVersion').toString().trim();
                const diskInfo = execSync('df -h / | tail -1').toString().trim().split(/\s+/);
                info.diskSize = diskInfo[1];
                info.diskUsed = diskInfo[2];
            } catch (e) {
                console.log('获取macOS信息失败:', e.message);
            }
        } else if (os.platform() === 'win32') {
            try {
                info.serialNumber = execSync('wmic bios get serialnumber').toString().trim().split('\n')[1].trim();
                info.machineModel = execSync('wmic csproduct get name').toString().trim().split('\n')[1].trim();
                info.cpuType = execSync('wmic cpu get name').toString().trim().split('\n')[1].trim();
                info.systemVersion = execSync('ver').toString().trim();
            } catch (e) {
                console.log('获取Windows信息失败:', e.message);
            }
        }
        
        info.fingerprint = getMachineFingerprint();
    } catch (e) {
        console.log('获取系统信息失败:', e.message);
    }
    return info;
}

if (pathname === '/api/enc/activate' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', () => {
            try {
                const { encId, code } = JSON.parse(body);
                const oldLevel = getLicenseLevel();
                const result = activationManager.activateEnc(encId, code);
                let needsRestart = false;
                if (result.success) {
                    const realLevel = getLicenseLevel();
                    featureLevel = realLevel;
                    if (oldLevel === 'free' && realLevel !== 'free') {
                        needsRestart = true;
                    }
                }
                res.writeHead(200);
                return res.end(JSON.stringify({ success: true, result, needsRestart }));
            } catch (e) {
                res.writeHead(400);
                return res.end(JSON.stringify({ success: false, error: e.message }));
            }
        });
        return;
    }

    if (pathname === '/api/start') {
        const query = parsed.query;
        const mode = query.mode || 'single';
        const config1Id = query.config1;
        const config2Id = query.config2;
        const useAuth = query.auth === 'true';
        const level = getLicenseLevel(); featureLevel = level;
        if (mode === 'dual' && level !== 'pro') { res.writeHead(403); return res.end(JSON.stringify({ error: 'dual_requires_pro' })); }
        const configs = listConfigs(); const cfg1 = configs.find(c => c.id === config1Id);
        if (!cfg1) { res.writeHead(400); return res.end(JSON.stringify({ error: 'config_not_found' })); }
        if (cfg1.needsActivation) {
            res.writeHead(403);
            return res.end(JSON.stringify({ error: 'needs_activation', title: cfg1.title, encId: cfg1.encId }));
        }
        if (!cfg1.authorized) { res.writeHead(403); return res.end(JSON.stringify({ error: 'machine_mismatch', title: cfg1.title })); }
        if (mode === 'dual') {
            const cfg2 = configs.find(c => c.id === config2Id);
            if (!cfg2) { res.writeHead(400); return res.end(JSON.stringify({ error: 'config_not_found' })); }
            if (cfg2.needsActivation) {
                res.writeHead(403);
                return res.end(JSON.stringify({ error: 'needs_activation', title: cfg2.title, encId: cfg2.encId }));
            }
            if (!cfg2.authorized) { res.writeHead(403); return res.end(JSON.stringify({ error: 'machine_mismatch', title: cfg2.title })); }
        }

        stopAllOSC(); checkOSCExists();
        currentMode = mode;
        const sendTarget = (level === 'free') ? '127.0.0.1:53000' : '127.0.0.1:53010';
        const authArgs = []; if (useAuth && checkWebPasswordFile()) { const content = fs.readFileSync(AUTH_FILE, 'utf8').trim(); const [u, p] = content.split(':'); authArgs.push('--authentication', `${u}:${p}`); }

        let configData = cfg1.payload;
        // cfg1.payload 结构：可能内含 _encVersion / perEncSalt / ciphertext / iv / authTag
        if (configData.ciphertext && configData.iv && configData.authTag) {
            try {
                let key;
                if (configData.perEncSalt && configData._encVersion >= 3) {
                    key = deriveEncKey(configData.perEncSalt);
                } else {
                    key = getLegacyEncKey();
                }
                configData = decryptData(configData, key);
            } catch (e) {
                log('ERROR', '二次解密失败: ' + e.message + ' keys=' + Object.keys(cfg1.payload).join(','));
                res.writeHead(500);
                return res.end(JSON.stringify({ error: 'decrypt_failed', detail: e.message }));
            }
        }
        if (level !== 'free') { try { const stat = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8')); if (stat.devices) configData = replaceDeviceVariables(configData, stat.devices); } catch (e) {} }
        const tmpFile = `/tmp/osc_main_${Date.now()}.json`; fs.writeFileSync(tmpFile, JSON.stringify(configData));
        const oscPort = '53011';
        const args = ['--port', '8777', '--osc-port', oscPort, '--send', sendTarget, '--read-only', '--load', tmpFile, ...authArgs];

        const isFreeApp = level === 'free';
        const isFreeEnc = cfg1.edition === 'free';

        // Free版只能运行Free版配置文件
        if (isFreeApp && !isFreeEnc) {
            res.writeHead(403);
            return res.end(JSON.stringify({ error: 'edition_mismatch', message: 'Free版只能运行Free版配置文件' }));
        }

        // 先启动转发器绑定 53001，再启动 OSC 实例
        userStoppedOSC = false;
        startForwarder();
        sendToForwarder({ command: 'setMode', mode: currentMode });

        if (HOT_STANDBY_ENABLED) {
            setTimeout(() => startStandbyForwarder(), 2000);
        }

        const child = spawn('node', [OSC_ENTRY, ...args], { cwd: OSC_DIR, stdio: 'pipe' });
        child.stdout.on('data', (d) => log('INFO', `[OSC主] ${d}`));
        child.stderr.on('data', (d) => log('ERROR', `[OSC主错误] ${d}`));
        oscProcesses.push(child); currentConfig = cfg1;

        let lanIP = '127.0.0.1'; try { const ip = execSync(`/sbin/ifconfig en0 | /usr/bin/grep 'inet ' | /usr/bin/awk '{print $2}' 2>/dev/null`, { encoding: 'utf8' }).trim(); if (ip) lanIP = ip; } catch (e) {}
        const response = { success: true, dual: false, url: 'http://127.0.0.1:8777', lanUrl: `http://${lanIP}:8777` };

        if (mode === 'dual') { const cfg2 = configs.find(c => c.id === config2Id); if (cfg2) { let configData2 = decryptEncPayload(cfg2.payload); if (level !== 'free') { try { const stat = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8')); if (stat.devices) configData2 = replaceDeviceVariables(configData2, stat.devices); } catch (e) {} } const tmpFile2 = `/tmp/osc_second_${Date.now()}.json`; fs.writeFileSync(tmpFile2, JSON.stringify(configData2)); const oscPort2 = '53012'; const args2 = ['--port', '8888', '--osc-port', oscPort2, '--send', sendTarget, '--read-only', '--load', tmpFile2, ...authArgs]; const child2 = spawn('node', [OSC_ENTRY, ...args2], { cwd: OSC_DIR, stdio: 'pipe' }); child2.stdout.on('data', (d) => log('INFO', `[OSC副] ${d}`)); child2.stderr.on('data', (d) => log('ERROR', `[OSC副错误] ${d}`)); oscProcesses.push(child2); response.dual = true; response.urls = ['http://127.0.0.1:8777','http://127.0.0.1:8888']; response.lanUrls = [`http://${lanIP}:8777`, `http://${lanIP}:8888`]; } }
        res.writeHead(200); return res.end(JSON.stringify(response));
    }
    if (pathname === '/api/stop') {
        userStoppedOSC = true;
        sendToForwarder({ command: 'shutdown' });
        stopAllOSC();
        if (forwarderProcess) { try { forwarderProcess.kill('SIGTERM'); } catch {} }
        if (standbyProcess)  { try { standbyProcess.kill('SIGTERM');  } catch {} }
        forwarderReady = false;
        standbyReady = false;
        res.writeHead(200); return res.end(JSON.stringify({ success: true }));
    }
    res.writeHead(404); res.end();
});

resetLogs();

try {
    const realLevel = getLicenseLevel();
    featureLevel = realLevel;
    log('INFO', `启动时授权等级: ${realLevel}`);
} catch (e) {
    log('ERROR', `预加载授权等级失败: ${e.message}`);
}

killStaleForwarderProcesses();
cleanPorts();
clearDeviceList();
initWebSocket(); // 初始化 WebSocket
server.listen(actualAPI_PORT, '127.0.0.1', () => {
    process.stdout.write('FEATURE_LEVEL: ' + featureLevel + '\n');
    process.stdout.write('INTERNAL_TOKEN: ' + INTERNAL_TOKEN + '\n');
    process.stdout.write('OSCscript backend running on http://127.0.0.1:' + actualAPI_PORT + '\n');
    log('INFO', `OSCscript backend running on http://127.0.0.1:${actualAPI_PORT}`);
    console.log('\n[NAS配置] 将以下 TOKEN 填入飞牛 NAS 的 INTERNAL_TOKEN 环境变量:');
    console.log(INTERNAL_TOKEN + '\n');
    if (HOT_STANDBY_ENABLED) {
        setTimeout(() => startStandbyForwarder(), 2000);
    }
});
process.on('exit', () => {
    isShuttingDown = true;
    sendToForwarder({ command: 'shutdown' });
    stopAllOSC();
    if (forwarderProcess) {
        try { forwarderProcess.kill('SIGTERM'); } catch {}
    }
    if (standbyProcess) {
        try { standbyProcess.kill('SIGTERM'); } catch {}
    }
    resetLogs();
    setTimeout(() => cleanPorts(), 500);
});
process.on('SIGINT', () => { isShuttingDown = true; process.exit(0); });
process.on('SIGTERM', () => { isShuttingDown = true; process.exit(0); });