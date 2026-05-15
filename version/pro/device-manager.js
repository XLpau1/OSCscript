const dgram = require('dgram');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync } = require('child_process');

function safeJsonParse(str, defaultValue = {}) {
    if (!str) return defaultValue;
    try { return JSON.parse(str); } catch (e) { return defaultValue; }
}

const USER_OSC_DIR = path.join(os.homedir(), 'Documents', 'OSC');
if (!fs.existsSync(USER_OSC_DIR)) {
    fs.mkdirSync(USER_OSC_DIR, { recursive: true });
}

const STATUS_FILE = path.join(USER_OSC_DIR, 'forwarder_status.json');
const DEVICE_SETTINGS_FILE = path.join(USER_OSC_DIR, 'device_settings.json');

let currentMode = 'single';
let devices = [];
let mainDeviceId = null;
let cmdSocket = null;
let fixedSocket = null;
let fixedSocketReady = false;
let heartbeatInterval = null;
let listenInterval = null;
let lastCueListsTime = 0;
const CUELISTS_COOLDOWN = 500;
let scanIntervalTimer = null;
let shutdownFlag = false;
let needPassword = false;
let isStandby = false;
let isActive = true;

const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
    if (args[i] === '--mode' && args[i + 1]) currentMode = args[i + 1];
    if (args[i] === '--standby') { isStandby = true; isActive = false; }
}

function emitEvent(event) {
    process.stdout.write('EVENT:' + JSON.stringify(event) + '\n');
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
        } else if (t === 'T' || t === 'F') {
            args.push({ type: t, value: t === 'T' });
        } else {
            offset += 4;
        }
    }
    return { address, args };
}

function loadDeviceSettings() {
    try {
        if (fs.existsSync(DEVICE_SETTINGS_FILE)) {
            const raw = JSON.parse(fs.readFileSync(DEVICE_SETTINGS_FILE, 'utf8'));
            const decoded = {};
            for (const [id, base64Value] of Object.entries(raw)) {
                try {
                    const jsonStr = Buffer.from(base64Value, 'base64').toString('utf8');
                    decoded[id] = JSON.parse(jsonStr);
                } catch (e) { decoded[id] = {}; }
            }
            return decoded;
        }
    } catch (e) {}
    return {};
}

function isAutoConnectEnabled(uniqueID) {
    const settings = loadDeviceSettings();
    return settings[uniqueID]?.autoConnect === true;
}

function initFixedSocket() {
    if (fixedSocket) return;
    fixedSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    fixedSocket.on('error', (err) => process.stderr.write('[Pro] 固定套接字错误: ' + err.message + '\n'));
    fixedSocket.on('message', (msg, rinfo) => {
        processReplyMessage(msg, rinfo);
    });
    fixedSocket.bind(53001, '0.0.0.0', () => {
        fixedSocket.setSendBufferSize(65536);
        fixedSocket.setRecvBufferSize(65536);
        fixedSocketReady = true;
        emitEvent({ type: 'socket_bound', port: 53001 });
    });
}

function sendOSC(ip, port, address, args) {
    if (!fixedSocket) return;
    const buf = packOSC(address, args);
    fixedSocket.send(buf, 0, buf.length, port, ip, (err) => {
        if (err) process.stderr.write('[Pro] 发送OSC失败 (' + ip + ':' + port + '): ' + err.message + '\n');
    });
}

function sendHandshake(device, password) {
    if (!fixedSocket) return;
    const pwd = (password !== undefined) ? password : '';
    const targetIP = isLocalIP(device.ip) ? '127.0.0.1' : device.ip;
    sendOSC(targetIP, 53000, '/workspace/' + device.uniqueID + '/connect', [{ type: 's', value: pwd }]);
}

function routeCommand(address, args) {
    if (address.startsWith('/reply/')) return;

    if (address === '/listen') {
        const mainDevice = devices.find(d => d.uniqueID === mainDeviceId && d.connected);
        if (mainDevice) {
            const targetIP = isLocalIP(mainDevice.ip) ? '127.0.0.1' : mainDevice.ip;
            sendOSC(targetIP, 53000, address, args);
        }
        return;
    }

    if (address.startsWith('/main/')) {
        const newAddr = address.replace(/^\/main/, '');
        const mainDevice = devices.find(d => d.uniqueID === mainDeviceId && d.connected);
        if (mainDevice) {
            const targetIP = isLocalIP(mainDevice.ip) ? '127.0.0.1' : mainDevice.ip;
            sendOSC(targetIP, 53000, newAddr, args);
        }
        return;
    }

    if (address.startsWith('/other/')) {
        const newAddr = address.replace(/^\/other/, '');
        devices.filter(d => d.connected && d.uniqueID !== mainDeviceId).forEach(dev => {
            const targetIP = isLocalIP(dev.ip) ? '127.0.0.1' : dev.ip;
            sendOSC(targetIP, 53000, newAddr, args);
        });
        return;
    }

    const newMsg = packOSC(address, args);
    const connectedDevices = devices.filter(d => d.connected);
    if (connectedDevices.length === 0) return;
    connectedDevices.forEach(dev => {
        const targetIP = isLocalIP(dev.ip) ? '127.0.0.1' : dev.ip;
        fixedSocket.send(newMsg, 0, newMsg.length, 53000, targetIP);
    });
}

function startCommandForwarder() {
    if (cmdSocket) return;
    cmdSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    cmdSocket.on('message', (msg) => {
        const parsed = parseOSC(msg);
        if (!parsed) return;

        if (parsed.address === '/promote' && isStandby && !isActive) {
            isActive = true;
            if (fs.existsSync(STATUS_FILE)) {
                try {
                    const saved = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8'));
                    devices = saved.devices || [];
                    mainDeviceId = saved.mainDeviceId || null;
                    needPassword = saved.needPassword || false;
                } catch (e) {}
            }
            scanNetwork();
            startHeartbeat();
            startListenInterval();
            emitEvent({ type: 'promoted', message: 'Pro 热备已接管' });
            return;
        }

        if (isStandby && !isActive) return;
        routeCommand(parsed.address, parsed.args);
    });
    cmdSocket.bind(53010, '0.0.0.0', () => {
        emitEvent({ type: 'cmd_socket_ready', port: 53010 });
    });
}

function scanNetwork() {
    if (!fixedSocket || !fixedSocketReady) return;
    const buf = packOSC('/workspaces');

    const interfaces = os.networkInterfaces();
    for (const name in interfaces) {
        for (const iface of interfaces[name]) {
            if (iface.family === 'IPv4' && !iface.internal) {
                const addr = iface.address.split('.');
                addr[3] = '255';
                fixedSocket.send(buf, 0, buf.length, 53000, addr.join('.'));
            }
        }
    }

    fixedSocket.send(buf, 0, buf.length, 53000, '127.0.0.1');
}

function processReplyMessage(msg, rinfo) {
    const parsed = parseOSC(msg);
    const addr = parsed ? parsed.address : '';
    let shouldForward = true;
    if (addr.startsWith('/reply/') && addr !== '/reply/workspaces') {
        const widMatch = addr.match(/^\/reply\/workspace\/([^/]+)/);
        if (widMatch) shouldForward = (widMatch[1] === mainDeviceId);
    }
    if (shouldForward) {
        fixedSocket.send(msg, 0, msg.length, 53011, '127.0.0.1');
        if (currentMode === 'dual') {
            fixedSocket.send(msg, 0, msg.length, 53012, '127.0.0.1');
        }
    }

    if (!parsed) return;
    const { address, args } = parsed;

    try {
        if (address === '/reply/workspaces') {
            const data = safeJsonParse(args[0]?.value, { data: [] });
            if (data.data?.length) {
                const now = Date.now();
                data.data.forEach(d => {
                    const existing = devices.find(dev => dev.uniqueID === d.uniqueID);
                    if (existing) {
                        const wasOnline = existing.online;
                        existing.ip = rinfo.address;
                        existing.workspace = d.displayName;
                        existing.version = d.version || '';
                        existing.online = true;
                        existing.lastSeenTime = now;
                        if (existing.subscribed === undefined) existing.subscribed = false;
                        if (existing.lastListenReplyTime === undefined) existing.lastListenReplyTime = 0;

                        if (!wasOnline) {
                            emitEvent({ type: 'device_online', uniqueID: d.uniqueID, data: { ip: rinfo.address, workspace: d.displayName, version: d.version } });
                            if (isAutoConnectEnabled(d.uniqueID) && !existing.connected) {
                                setTimeout(() => {
                                    const dev = devices.find(dd => dd.uniqueID === d.uniqueID);
                                    if (dev && dev.online && !dev.connected) {
                                        const settings = loadDeviceSettings();
                                        const pwd = (settings[d.uniqueID] && settings[d.uniqueID].password) ? settings[d.uniqueID].password : '';
                                        dev.password = pwd;
                                        sendHandshake(dev, pwd);
                                    }
                                }, 500);
                            }
                        }
                    } else {
                        devices.push({
                            ip: rinfo.address,
                            workspace: d.displayName,
                            uniqueID: d.uniqueID,
                            version: d.version || '',
                            connected: false,
                            handshakePending: false,
                            latency: -1,
                            online: true,
                            lastSeenTime: now,
                            heartbeatLostAt: 0,
                            subscribed: false,
                            lastListenReplyTime: 0
                        });
                        emitEvent({ type: 'device_online', uniqueID: d.uniqueID, data: { ip: rinfo.address, workspace: d.displayName, version: d.version } });
                        if (isAutoConnectEnabled(d.uniqueID)) {
                            setTimeout(() => {
                                const dev = devices.find(dd => dd.uniqueID === d.uniqueID);
                                if (dev && dev.online && !dev.connected) {
                                    const settings = loadDeviceSettings();
                                    const pwd = (settings[d.uniqueID] && settings[d.uniqueID].password) ? settings[d.uniqueID].password : '';
                                    dev.password = pwd;
                                    sendHandshake(dev, pwd);
                                }
                            }, 500);
                        }
                    }
                });
            }
            if (!mainDeviceId) {
                const localDevices = devices.filter(d => isLocalIP(d.ip));
                if (localDevices.length > 0) {
                    mainDeviceId = localDevices[0].uniqueID;
                    emitEvent({ type: 'main_device_changed', uniqueID: mainDeviceId });
                }
            }
            saveStatus();
            return;
        }

        if (address.startsWith('/reply/workspace/') && address.endsWith('/connect')) {
            const segments = address.split('/');
            const uniqueID = segments[segments.length - 2];
            const dataStr = args[0]?.value;
            const dev = devices.find(d => d.uniqueID === uniqueID);
            if (!dev) return;
            dev.handshakePending = false;

            if (dataStr && (dataStr.includes('badpass') || dataStr.trim() === 'ok' || dataStr.trim() === 'ok:')) {
                dev.connected = false;
                needPassword = true;
                saveStatus();
                emitEvent({ type: 'need_password', value: true, uniqueID });
                emitEvent({ type: 'device_disconnected', uniqueID, reason: 'badpass' });
            } else if (dataStr && (dataStr.includes('ok:view') || dataStr.includes('ok:edit') || dataStr.includes('ok:control'))) {
                const wasConnected = dev.connected;
                dev.connected = true;
                dev.lastHeartbeatReply = Date.now();
                if (!mainDeviceId) {
                    mainDeviceId = uniqueID;
                    emitEvent({ type: 'main_device_changed', uniqueID });
                }
                needPassword = false;
                saveStatus();
                emitEvent({ type: 'need_password', value: false });
                emitEvent({ type: 'device_heartbeat', uniqueID });

                if (!wasConnected) {
                    emitEvent({ type: 'device_connected', uniqueID });
                    adjustScanInterval();

                    if (!dev.subscribed) {
                        setTimeout(() => {
                            if (dev.connected && mainDeviceId === uniqueID) {
                                const targetIP = isLocalIP(dev.ip) ? '127.0.0.1' : dev.ip;
                                sendOSC(targetIP, 53000, '/udpKeepAlive', [{ type: 's', value: '1' }]);
                                sendOSC(targetIP, 53000, '/forgetMeNot', [{ type: 's', value: '1' }]);
                                sendOSC(targetIP, 53000, '/updates', [{ type: 's', value: '1' }]);
                                setTimeout(() => {
                                    if (mainDeviceId === uniqueID && dev.connected) {
                                        sendOSC(targetIP, 53000, '/listen');
                                    }
                                }, 500);
                            }
                            dev.subscribed = true;
                        }, 1000);
                    }
                }
            }
            return;
        }

        const updateMatch = address.match(/\/update\/workspace\/([^\/]+)\/cue_id\/([^\/]+)/);
        if (updateMatch) {
            const mainDevice = devices.find(d => d.uniqueID === mainDeviceId && d.connected);
            if (mainDevice) {
                const targetIP = isLocalIP(mainDevice.ip) ? '127.0.0.1' : mainDevice.ip;
                sendOSC(targetIP, 53000, '/cue/active/level/0/0');
                sendOSC(targetIP, 53000, '/cue/active/mute/channel/1');
                const now = Date.now();
                if (now - lastCueListsTime > CUELISTS_COOLDOWN) {
                    lastCueListsTime = now;
                    sendOSC(targetIP, 53000, '/cueLists');
                }
            }
        }

        if (args[0]?.value) {
            const msgValue = String(args[0].value).trim();
            if (msgValue.startsWith('{') || msgValue.startsWith('[')) {
                try {
                    const response = JSON.parse(msgValue);
                    if (response.status === 'denied' && response.workspace_id) {
                        const dev = devices.find(d => d.uniqueID === response.workspace_id);
                        if (dev && dev.connected) {
                            dev.connected = false;
                            dev.subscribed = false;
                            emitEvent({ type: 'device_disconnected', uniqueID: response.workspace_id, reason: 'denied' });
                            emitEvent({ type: 'need_password', value: true, uniqueID: response.workspace_id });
                            saveStatus();
                        }
                    }
                    if (response.status === 'ok' && response.data && Array.isArray(response.data)) {
                        emitEvent({ type: 'cue_lists', data: response.data, address });
                    }
                    if (response.status === 'ok' && typeof response.data === 'number' && (address === '/reply/cue/*/duration' || address === '/reply/cue/active/duration')) {
                        let cueId = null;
                        if (response.address) {
                            const m = response.address.match(/cue_id\/([^/]+)/);
                            if (m) cueId = m[1];
                        }
                        emitEvent({ type: 'cue_duration', data: response.data, cueId, address: response.address || address });
                    }
                } catch (e) {}
            }
        }
    } catch (e) {}
}

function checkOffline() {
    const now = Date.now();
    let changed = false;
    devices.forEach(dev => {
        const lastActivity = Math.max(dev.lastSeenTime || 0, dev.lastHeartbeatReply || 0, dev.lastListenReplyTime || 0);
        if (dev.online && !dev.suspectedOfflineAt && (now - lastActivity) > 3000) {
            dev.suspectedOfflineAt = now;
        }
        if (dev.suspectedOfflineAt && (now - lastActivity) <= 3000) {
            dev.suspectedOfflineAt = undefined;
        }
        if (dev.online && dev.suspectedOfflineAt && (now - dev.suspectedOfflineAt) > 1500) {
            dev.online = false;
            dev.connected = false;
            dev.suspectedOfflineAt = undefined;
            dev.subscribed = false;
            changed = true;
            emitEvent({ type: 'device_offline', uniqueID: dev.uniqueID });
        }
    });
    if (changed) saveStatus();
}

function reconnectAutoDevices() {
    const now = Date.now();
    const settings = loadDeviceSettings();
    devices.forEach(dev => {
        if (dev.online && !dev.connected && isAutoConnectEnabled(dev.uniqueID)) {
            if (dev.lastReconnectAttempt && (now - dev.lastReconnectAttempt) < 5000) return;
            dev.lastReconnectAttempt = now;
            const pwd = (settings[dev.uniqueID] && settings[dev.uniqueID].password) ? settings[dev.uniqueID].password : '';
            dev.password = pwd;
            sendHandshake(dev, pwd);
        }
    });
}

function adjustScanInterval() {
    if (scanIntervalTimer) clearInterval(scanIntervalTimer);
    scanIntervalTimer = setInterval(() => {
        scanNetwork();
        checkOffline();
        reconnectAutoDevices();
    }, 3000);
    if (!isStandby) pingDevicesStart();
}

let pingTimer = null;
function pingDevicesStart() {
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = setInterval(() => {
        devices.filter(d => d.online).forEach(dev => {
            const target = isLocalIP(dev.ip) ? '127.0.0.1' : dev.ip;
            try {
                const output = execSync('ping -c 1 -t 1 ' + target + ' | grep time= | awk -F\'time=\' \'{print $2}\' | awk \'{print $1}\'', {
                    encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore']
                }).trim();
                const newLatency = parseFloat(output) || -1;
                if (dev.latency !== newLatency) {
                    dev.latency = newLatency;
                    emitEvent({ type: 'device_updated', uniqueID: dev.uniqueID, changes: { latency: newLatency } });
                }
            } catch (e) { dev.latency = -1; }
        });
    }, 3000);
}

function saveStatus() {
    try {
        const mainWorkspace = devices.find(d => d.uniqueID === mainDeviceId)?.workspace || '';
        const status = {
            connected: devices.some(d => d.connected),
            workspace: mainWorkspace,
            devices: devices.map(d => {
                const { lastSeenTime, suspectedOfflineAt, lastReconnectAttempt, ...rest } = d;
                return rest;
            }),
            mainDeviceId,
            needPassword
        };
        const tempFile = STATUS_FILE + '.tmp';
        fs.writeFileSync(tempFile, JSON.stringify(status), 'utf8');
        fs.renameSync(tempFile, STATUS_FILE);
    } catch (e) {}
}

function startHeartbeat() {
    if (heartbeatInterval) clearInterval(heartbeatInterval);
    heartbeatInterval = setInterval(() => {
        devices.filter(d => d.connected).forEach(d => {
            const pwd = (typeof d.password === 'string') ? d.password : '';
            sendHandshake(d, pwd);
        });
        const now = Date.now();
        devices.forEach(dev => {
            if (dev.connected && (now - (dev.lastHeartbeatReply || 0)) > 3000) {
                dev.heartbeatLostAt = now;
                emitEvent({ type: 'heartbeat_timeout', device: dev.workspace || dev.uniqueID });
                scanNetwork();
            }
        });
    }, 2000);
}

function startListenInterval() {
    if (listenInterval) clearInterval(listenInterval);
    listenInterval = setInterval(() => {
        const mainDevice = devices.find(d => d.uniqueID === mainDeviceId && d.connected);
        if (mainDevice) {
            const targetIP = isLocalIP(mainDevice.ip) ? '127.0.0.1' : mainDevice.ip;
            sendOSC(targetIP, 53000, '/listen');
            sendOSC(targetIP, 53000, '/updates', [{ type: 's', value: '1' }]);
        }
    }, 30000);
}

process.stdin.on('data', chunk => {
    const lines = chunk.toString().split('\n');
    lines.forEach(line => {
        line = line.trim();
        if (!line) return;
        try {
            const cmd = JSON.parse(line);
            if (!cmd || !cmd.command) return;

            if (cmd.command === 'promote' && isStandby && !isActive) {
                isActive = true;
                if (fs.existsSync(STATUS_FILE)) {
                    try {
                        const saved = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8'));
                        devices = saved.devices || [];
                        mainDeviceId = saved.mainDeviceId || null;
                        needPassword = saved.needPassword || false;
                    } catch (e) {}
                }
                scanNetwork();
                startHeartbeat();
                startListenInterval();
                adjustScanInterval();
                emitEvent({ type: 'promoted', message: 'Pro 热备已接管 (stdin)' });
                return;
            }

            if (isStandby && !isActive) return;

            if (cmd.command === 'scan') scanNetwork();
            else if (cmd.command === 'connectDevice') {
                const dev = devices.find(d => d.uniqueID === cmd.uniqueID);
                if (dev) {
                    const pwd = cmd.password !== undefined ? cmd.password : '';
                    dev.password = pwd;
                    sendHandshake(dev, pwd);
                }
            } else if (cmd.command === 'disconnectDevice') {
                const dev = devices.find(d => d.uniqueID === cmd.uniqueID);
                if (dev) {
                    dev.connected = false;
                    dev.subscribed = false;
                    dev.handshakePending = false;
                    saveStatus();
                    emitEvent({ type: 'device_disconnected', uniqueID: cmd.uniqueID });
                    adjustScanInterval();
                }
            } else if (cmd.command === 'setMode') {
                currentMode = cmd.mode;
            } else if (cmd.command === 'disconnectAll') {
                devices.forEach(dev => {
                    if (dev.connected) {
                        dev.connected = false;
                        dev.subscribed = false;
                        emitEvent({ type: 'device_disconnected', uniqueID: dev.uniqueID });
                    }
                });
                saveStatus();
            } else if (cmd.command === 'shutdown') {
                shutdownFlag = true;
                if (heartbeatInterval) clearInterval(heartbeatInterval);
                if (listenInterval) clearInterval(listenInterval);
                if (scanIntervalTimer) clearInterval(scanIntervalTimer);
                if (pingTimer) clearInterval(pingTimer);
                process.exit(0);
            } else if (cmd.command === 'setMainDevice') {
                mainDeviceId = cmd.uniqueID;
                saveStatus();
                emitEvent({ type: 'main_device_changed', uniqueID: cmd.uniqueID });
            }
        } catch (e) {}
    });
});

initFixedSocket();
startCommandForwarder();

emitEvent({ type: 'startup', level: 'pro', standby: isStandby });

if (isStandby) {
    emitEvent({ type: 'ready', message: 'Pro 热备转发器已就绪 (待命模式)' });
    setTimeout(() => process.stdout.write('DEVICE_MANAGER_READY\n'), 100);
} else {
    startHeartbeat();
    startListenInterval();

    const waitForSocket = setInterval(() => {
        if (fixedSocketReady) {
            clearInterval(waitForSocket);
            saveStatus();
            scanNetwork();
            adjustScanInterval();
            emitEvent({ type: 'ready', message: 'Pro 转发器已启动 (53001/53010 + LAN)' });
            setTimeout(() => process.stdout.write('DEVICE_MANAGER_READY\n'), 100);
        }
    }, 50);
}

process.on('exit', () => {
    if (heartbeatInterval) clearInterval(heartbeatInterval);
    if (listenInterval) clearInterval(listenInterval);
    if (scanIntervalTimer) clearInterval(scanIntervalTimer);
    if (pingTimer) clearInterval(pingTimer);
    if (cmdSocket) try { cmdSocket.close(); } catch {}
    if (fixedSocket) try { fixedSocket.close(); } catch {}
});
process.on('uncaughtException', (err) => {
    process.stderr.write('[Pro] 未捕获异常: ' + err.message + '\n' + err.stack + '\n');
});
process.on('unhandledRejection', (reason) => {
    process.stderr.write('[Pro] 未处理的 Promise 拒绝: ' + reason + '\n');
});