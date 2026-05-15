const dgram = require('dgram');
const fs = require('fs');
const path = require('path');
const os = require('os');

const USER_OSC_DIR = path.join(os.homedir(), 'Documents', 'OSC');
if (!fs.existsSync(USER_OSC_DIR)) {
    fs.mkdirSync(USER_OSC_DIR, { recursive: true });
}

const STATUS_FILE = path.join(USER_OSC_DIR, 'forwarder_status.json');

let fixedSocket = null;
let fixedSocketReady = false;
let isStandby = false;
let isActive = true;
let shutdownFlag = false;
let devices = [];
let mainDeviceId = null;
let listenTimer = null;

const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
    if (args[i] === '--standby') {
        isStandby = true;
        isActive = false;
    }
}

function emitEvent(event) {
    process.stdout.write('EVENT:' + JSON.stringify(event) + '\n');
}

function packOSC(address, args) {
    if (!args) args = [];
    let addrBuf = Buffer.from(address + '\0');
    while (addrBuf.length % 4 !== 0) addrBuf = Buffer.concat([addrBuf, Buffer.alloc(1)]);
    let typeStr = ',' + args.map(a => a.type).join('');
    let typeBuf = Buffer.from(typeStr + '\0');
    while (typeBuf.length % 4 !== 0) typeBuf = Buffer.concat([typeBuf, Buffer.alloc(1)]);
    let dataBuf = Buffer.alloc(0);
    for (const a of args) {
        if (a.type === 's') {
            let s = Buffer.from(a.value + '\0');
            while (s.length % 4 !== 0) s = Buffer.concat([s, Buffer.alloc(1)]);
            dataBuf = Buffer.concat([dataBuf, s]);
        } else if (a.type === 'i') {
            const buf = Buffer.allocUnsafe(4);
            buf.writeInt32BE(a.value, 0);
            dataBuf = Buffer.concat([dataBuf, buf]);
        } else if (a.type === 'f') {
            const buf = Buffer.allocUnsafe(4);
            buf.writeFloatBE(a.value, 0);
            dataBuf = Buffer.concat([dataBuf, buf]);
        }
    }
    return Buffer.concat([addrBuf, typeBuf, dataBuf]);
}

function sendOSC(ip, port, address, args) {
    if (!fixedSocket) return;
    const buf = packOSC(address, args);
    fixedSocket.send(buf, 0, buf.length, port, ip, (err) => {
        if (err) process.stderr.write('[Free] 发送OSC失败 (' + ip + ':' + port + '): ' + err.message + '\n');
    });
}

function saveStatus() {
    try {
        const mainWorkspace = devices.find(d => d.uniqueID === mainDeviceId)?.workspace || '';
        const tempFile = STATUS_FILE + '.tmp';
        fs.writeFileSync(tempFile, JSON.stringify({
            connected: false,
            workspace: mainWorkspace,
            devices: devices.map(d => ({ ip: d.ip, workspace: d.workspace, uniqueID: d.uniqueID, version: d.version, connected: false, online: d.online })),
            mainDeviceId,
            needPassword: false
        }), 'utf8');
        fs.renameSync(tempFile, STATUS_FILE);
    } catch (e) {}
}

function safeJsonParse(str, defaultValue = {}) {
    if (!str) return defaultValue;
    try { return JSON.parse(str); } catch (e) { return defaultValue; }
}

function parseOSC(buf) {
    let offset = 0;
    let addrEnd = buf.indexOf(0, offset);
    if (addrEnd === -1) return null;
    const address = buf.slice(offset, addrEnd).toString();
    offset = Math.ceil((addrEnd + 1) / 4) * 4;
    if (buf[offset] !== 0x2c) return null;
    let typeEnd = buf.indexOf(0, offset);
    if (typeEnd === -1) return null;
    const types = buf.slice(offset + 1, typeEnd).toString();
    offset = Math.ceil((typeEnd + 1) / 4) * 4;
    const args = [];
    for (const t of types) {
        if (t === 's') {
            let strEnd = buf.indexOf(0, offset);
            if (strEnd === -1) break;
            args.push({ type: 's', value: buf.slice(offset, strEnd).toString() });
            offset = Math.ceil((strEnd + 1) / 4) * 4;
        } else if (t === 'i') {
            args.push({ type: 'i', value: buf.readInt32BE(offset) });
            offset += 4;
        } else if (t === 'f') {
            args.push({ type: 'f', value: buf.readFloatBE(offset) });
            offset += 4;
        } else {
            offset += 4;
        }
    }
    return { address, args };
}

function processReplyMessage(msg, rinfo) {
    const parsed = parseOSC(msg);
    if (!parsed) return;
    const { address, args } = parsed;

    if (address === '/reply/workspaces') {
        const data = safeJsonParse(args[0]?.value, { data: [] });
        if (data.data?.length) {
            const now = Date.now();
            // Free 版仅跟踪单台设备，首次发现或来自同一设备时才更新
            const d = data.data[0];
            const existing = devices.find(dev => dev.uniqueID === d.uniqueID);
            if (existing) {
                const wasOffline = !existing.online;
                existing.ip = rinfo.address;
                existing.workspace = d.displayName;
                existing.version = d.version || '';
                existing.online = true;
                existing.lastSeenTime = now;
                if (wasOffline) {
                    emitEvent({ type: 'device_online', uniqueID: d.uniqueID,
                        data: { ip: rinfo.address, workspace: d.displayName, version: d.version } });
                }
            } else {
                // 清旧换新：移除所有旧设备，只保留当前
                devices.length = 0;
                devices.push({
                    ip: rinfo.address,
                    workspace: d.displayName,
                    uniqueID: d.uniqueID,
                    version: d.version || '',
                    connected: false,
                    online: true,
                    lastSeenTime: now
                });
                startListenLoop();
                emitEvent({ type: 'device_online', uniqueID: d.uniqueID,
                    data: { ip: rinfo.address, workspace: d.displayName, version: d.version } });
            }
        }
        if (!mainDeviceId && devices.length > 0) {
            mainDeviceId = devices[0].uniqueID;
            emitEvent({ type: 'main_device_changed', uniqueID: mainDeviceId });
        }
        saveStatus();
    }
}

function initFixedSocket() {
    if (fixedSocket) return;
    fixedSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    fixedSocket.on('error', (err) => process.stderr.write('[Free] 固定套接字错误: ' + err.message + '\n'));
    fixedSocket.on('message', (msg, rinfo) => {
        processReplyMessage(msg, rinfo);
        fixedSocket.send(msg, 0, msg.length, 53011, '127.0.0.1', (err) => {
            if (err) process.stderr.write('[Free] 转发回复失败: ' + err.message + '\n');
        });
    });
    fixedSocket.bind(53001, '0.0.0.0', () => {
        fixedSocket.setSendBufferSize(65536);
        fixedSocket.setRecvBufferSize(65536);
        fixedSocketReady = true;
        emitEvent({ type: 'socket_bound', port: 53001 });
        emitEvent({ type: 'info', message: 'Free 转发器: fixedSocket 已绑定 53001' });
    });
}

function startListenLoop() {
    stopListenLoop();
    let burstCount = 0;
    listenTimer = setTimeout(function burst() {
        sendOSC('127.0.0.1', 53000, '/listen');
        burstCount++;
        if (burstCount < 3) {
            listenTimer = setTimeout(burst, 1000);
        } else {
            listenTimer = setInterval(() => {
                sendOSC('127.0.0.1', 53000, '/listen');
            }, 30000);
        }
    }, 1000);
}

function stopListenLoop() {
    if (listenTimer) {
        clearTimeout(listenTimer);
        clearInterval(listenTimer);
        listenTimer = null;
    }
}

const DEVICE_TIMEOUT_MS = 6000;

function checkDeviceTimeout() {
    const now = Date.now();
    let anyOffline = false;
    for (const d of devices) {
        if (d.online && (now - d.lastSeenTime) > DEVICE_TIMEOUT_MS) {
            d.online = false;
            anyOffline = true;
            emitEvent({ type: 'device_offline', uniqueID: d.uniqueID });
        }
    }
    if (anyOffline) {
        saveStatus();
        if (!devices.some(d => d.online)) {
            stopListenLoop();
        }
    }
}

function startTimers() {
    setInterval(() => {
        sendOSC('127.0.0.1', 53000, '/workspaces');
    }, 3000);
    setInterval(checkDeviceTimeout, 5000);
}

process.stdin.on('data', chunk => {
    const lines = chunk.toString().split('\n');
    lines.forEach(line => {
        line = line.trim();
        if (!line) return;
        try {
            const cmd = JSON.parse(line);
            if (!cmd || !cmd.command) return;

            if (cmd.command === 'shutdown') {
                shutdownFlag = true;
                if (fixedSocket) try { fixedSocket.close(); } catch {}
                process.exit(0);
            }
            if (cmd.command === 'promote' && isStandby && !isActive) {
                isActive = true;
                emitEvent({ type: 'promoted', message: '热备已接管为主转发器' });
                startTimers();
                emitEvent({ type: 'ready', message: 'Free 热备转发器已接管' });
            }
        } catch (e) {}
    });
});

initFixedSocket();

emitEvent({ type: 'startup', level: 'free', standby: isStandby });

if (isStandby) {
    emitEvent({ type: 'ready', message: 'Free 热备转发器已就绪 (待命模式)' });
    setTimeout(() => process.stdout.write('DEVICE_MANAGER_READY\n'), 100);
} else {
    const waitForSocket = setInterval(() => {
        if (fixedSocketReady) {
            clearInterval(waitForSocket);
            saveStatus();
            startTimers();
            emitEvent({ type: 'ready', message: 'Free 转发器已启动 (53001↔53011)' });
            setTimeout(() => process.stdout.write('DEVICE_MANAGER_READY\n'), 100);
        }
    }, 50);
}

process.on('exit', () => {
    if (fixedSocket) try { fixedSocket.close(); } catch {}
});
process.on('uncaughtException', (err) => {
    process.stderr.write('[Free] 未捕获异常: ' + err.message + '\n' + err.stack + '\n');
});
process.on('unhandledRejection', (reason) => {
    process.stderr.write('[Free] 未处理的 Promise 拒绝: ' + reason + '\n');
});