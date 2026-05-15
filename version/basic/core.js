window.APP = {};

(function() {
    const { ipcRenderer } = require('electron');
    window.ipcRenderer = ipcRenderer;

    const API_PORT = window.OSCS_ACTUAL_API_PORT || 31416;
    const WS_PORT = window.OSCS_ACTUAL_WS_PORT || 31417;
    const AUTH_TOKEN = window.OSCS_TOKEN || '';

    const API = `http://127.0.0.1:${API_PORT}/api`;
    APP.API = API;
    APP.devices = [];
    APP.mainDeviceId = null;
    APP.cueLists = [];
    APP.cueDurations = {};
    APP.isRunning = false;
    APP.currentFeatureLevel = 'basic';
    APP.currentMode = 'single';
    APP.currentConfigs = [];
    APP.connectStateMap = new Map();
    APP.pendingTimeouts = new Map();
    APP.errorMessages = [];
    APP.errorIndex = 0;
    APP.errorTimer = null;
    APP.needPassword = false;
    APP.deviceIconConfig = [];
    APP.deviceListRendered = false;
    APP.originalPlaceholder = null;
    APP.manualDisconnectSet = new Set();
    APP.ecgEnabled = true;
    APP._initialized = false;

    let ws = null;
    let wsReconnectTimer = null;

    const originalFetch = window.fetch;
    window.fetch = function(url, options = {}) {
        if (!options.headers) options.headers = {};
        options.headers['x-oscs-act'] = AUTH_TOKEN;
        return originalFetch(url, options);
    };

    APP.loadDeviceSetting = async function(uniqueID) {
        try {
            const res = await fetch(API + '/device-settings?uniqueID=' + uniqueID);
            return await res.json();
        } catch(e) { return { password: '', autoConnect: false }; }
    };
    APP.saveDeviceSetting = async function(uniqueID, password, autoConnect, isMainDevice) {
        await fetch(API + '/device-settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ uniqueID, password, autoConnect, isMainDevice })
        });
    };

    APP.loadECGSettings = async function() {
        try {
            const res = await fetch(API + '/ecg-settings');
            const data = await res.json();
            APP.ecgEnabled = data.ecgEnabled;
            return data.ecgEnabled;
        } catch(e) { return true; }
    };
    APP.saveECGSettings = async function(ecgEnabled) {
        await fetch(API + '/ecg-settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ecgEnabled })
        });
        APP.ecgEnabled = ecgEnabled;
    };

    APP.loadHTMLComponents = async function() {
        const headerResp = await fetch('../shared/templates/header-card.html');
        document.getElementById('headerCardContainer').innerHTML = await headerResp.text();

        const deviceResp = await fetch('../shared/templates/device-list.html');
        document.getElementById('deviceListContainer').innerHTML = await deviceResp.text();

        const configResp = await fetch('../shared/templates/config-panel.html');
        document.getElementById('configContainer').innerHTML = await configResp.text();

        const successResp = await fetch('../shared/templates/success-container.html');
        document.getElementById('successContainer').innerHTML = await successResp.text();

        APP.originalPlaceholder = document.getElementById('placeholderMsg');
    };

    APP.initApp = async function() {
        await APP.loadECGSettings();
        if (typeof HeaderCard !== 'undefined') HeaderCard.init();
        if (typeof DeviceList !== 'undefined') DeviceList.init();
        if (typeof ConfigPanel !== 'undefined') ConfigPanel.init();
        if (typeof SuccessContainer !== 'undefined') SuccessContainer.init();

        await APP.loadLicense();
        await APP.loadIconConfig();
        await APP.loadConfigs();
        APP.connectWebSocket();
        APP._initialized = true;
        APP.refreshStatus();
    };

    function connectWebSocket() {
        if (ws) { ws.close(); }
        ws = new WebSocket(`ws://127.0.0.1:${WS_PORT}?token=${AUTH_TOKEN}`);
        ws.onopen = () => {
            console.log('WebSocket 已连接');
            if (wsReconnectTimer) { clearTimeout(wsReconnectTimer); wsReconnectTimer = null; }
        };
        ws.onmessage = (event) => {
            try {
                const data = JSON.parse(event.data);
                handleEvent(data);
            } catch (e) { console.error('[解析错误] WebSocket消息解析失败:', e.message); }
        };
        ws.onclose = () => {
            console.log('WebSocket 断开，3秒后重连');
            wsReconnectTimer = setTimeout(connectWebSocket, 3000);
        };
        ws.onerror = (err) => { console.error('WebSocket 错误', err); };
    }
    APP.connectWebSocket = connectWebSocket;

    APP.refreshStatus = async function() {
        if (!APP._initialized) return;
        try {
            const res = await fetch(API + '/status');
            const s = await res.json();
            const wasRunning = APP.isRunning;
            APP.isRunning = s.running;
            if (s.mainDeviceId !== undefined) APP.mainDeviceId = s.mainDeviceId;
            APP.needPassword = s.needPassword || false;
            APP.devices = s.devices || [];
            if (s.ecgEnabled !== undefined) APP.ecgEnabled = s.ecgEnabled;

            if (wasRunning !== APP.isRunning) {
                console.log('Core: Service status changed from', wasRunning, 'to', APP.isRunning);
                document.dispatchEvent(new CustomEvent('app-status-changed', { detail: { isRunning: APP.isRunning } }));
            }

            if (APP.devices.length > 0 && !APP.mainDeviceId) {
                const local = APP.devices.find(d => d.isLocal);
                if (local) {
                    APP.mainDeviceId = local.uniqueID;
                    fetch(API + '/set-main-device', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ uniqueID: local.uniqueID }) });
                }
            }

            if (!APP.isRunning) {
                DeviceList.showPlaceholder();
                APP.deviceListRendered = false;
                APP.setLed('yellow', '已停止');
            } else {
                if (wasRunning !== APP.isRunning || !APP.deviceListRendered) {
                    await DeviceList.render();
                }
            }

            const serviceStatus = document.getElementById('serviceStatus');
            if (serviceStatus && typeof HeaderCard !== 'undefined' && HeaderCard.animateTextChange) {
                HeaderCard.animateTextChange(serviceStatus, s.running ? '运行中' : '已停止');
            } else if (serviceStatus) {
                serviceStatus.textContent = s.running ? '运行中' : '已停止';
            }

            const launchBtn = document.getElementById('launchBtn');
            const stopBtn = document.getElementById('stopBtn');
            const runningBtnSpan = launchBtn ? launchBtn.querySelector('span') : null;
            if (APP.isRunning) {
                if (launchBtn) launchBtn.classList.add('running');
                if (runningBtnSpan) runningBtnSpan.textContent = '⚡ 运行中…';
                if (stopBtn) stopBtn.classList.add('visible');
                if (wasRunning !== APP.isRunning) {
                    const configPanel = document.querySelector('.config-panel');
                    if (configPanel) configPanel.classList.add('hidden');
                    const savedData = localStorage.getItem('osc_last_success_data');
                    if (savedData && typeof SuccessContainer !== 'undefined') {
                        try { SuccessContainer.show(JSON.parse(savedData)); } catch(e) {}
                    }
                }
            } else {
                if (launchBtn) launchBtn.classList.remove('running');
                if (runningBtnSpan) runningBtnSpan.textContent = '▶ 启动 OSC 服务';
                if (stopBtn) stopBtn.classList.remove('visible');
            }

            HeaderCard.updateCard1Status();
            HeaderCard.updateConfigDisplayStatus();
            HeaderCard.updateLEDByState();
            HeaderCard.updateLogoByState();
        } catch(e) { console.error('[更新错误] 更新头部卡片失败:', e.message); }
    };

    function handleEvent(event) {
        switch (event.type) {
            case 'initial_state':
                APP.isRunning = event.running;
                APP.devices = event.devices || [];
                APP.mainDeviceId = event.mainDeviceId;
                APP.needPassword = event.needPassword || false;
                APP.currentFeatureLevel = event.featureLevel;
                APP.applyFeatureLevelUI(APP.currentFeatureLevel);
                HeaderCard.updateLogoByState();
                if (APP.isRunning) {
                    DeviceList.render();
                }
                break;

            case 'device_online':
                const devOnline = APP.devices.find(d => d.uniqueID === event.uniqueID);
                if (devOnline) {
                    devOnline.online = true;
                    Object.assign(devOnline, event.data);
                } else {
                    APP.devices.push({
                        uniqueID: event.uniqueID,
                        online: true,
                        connected: false,
                        ...event.data
                    });
                }
                DeviceList.onDeviceOnline(event.uniqueID, event.data);
                HeaderCard.updateLogoByState();
                break;

            case 'device_offline':
                const devOff = APP.devices.find(d => d.uniqueID === event.uniqueID);
                if (devOff) {
                    devOff.online = false;
                    devOff.connected = false;
                    DeviceList.onDeviceOffline(event.uniqueID);
                    HeaderCard.updateLogoByState();
                }
                break;

            case 'device_connected':
                const devCon = APP.devices.find(d => d.uniqueID === event.uniqueID);
                if (devCon) {
                    devCon.connected = true;
                    DeviceList.onDeviceConnected(event.uniqueID);
                    HeaderCard.updateLogoByState();
                    HeaderCard.updateCard1Status();
                    HeaderCard.updateConfigDisplayStatus();
                    document.dispatchEvent(new CustomEvent('device_connected', { detail: { uniqueID: event.uniqueID } }));
                }
                break;

            case 'device_heartbeat':
                const devHb = APP.devices.find(d => d.uniqueID === event.uniqueID);
                if (devHb) {
                    devHb.lastHeartbeatReply = Date.now();
                    document.dispatchEvent(new CustomEvent('device_heartbeat', { detail: { uniqueID: event.uniqueID } }));
                }
                break;

            case 'cue_lists':
                APP.cueLists = event.data || [];
                document.dispatchEvent(new CustomEvent('cue_lists_updated', { detail: { data: APP.cueLists } }));
                break;

            case 'cue_duration':
                if (!APP.cueDurations) APP.cueDurations = {};
                if (event.cueId) {
                    APP.cueDurations[event.cueId] = event.data;
                }
                document.dispatchEvent(new CustomEvent('cue_duration_updated', { detail: { cueId: event.cueId, data: event.data } }));
                break;

            case 'device_disconnected':
                const devDiscon = APP.devices.find(d => d.uniqueID === event.uniqueID);
                if (devDiscon) {
                    devDiscon.connected = false;
                    DeviceList.onDeviceDisconnected(event.uniqueID);
                    HeaderCard.updateLogoByState();
                }
                break;

            case 'device_updated':
                const devUpd = APP.devices.find(d => d.uniqueID === event.uniqueID);
                if (devUpd) {
                    Object.assign(devUpd, event.changes);
                    DeviceList.onDeviceUpdated(event.uniqueID, event.changes);
                }
                break;

            case 'need_password':
                APP.needPassword = event.value;
                HeaderCard.updateConfigDisplayStatus();
                break;

            case 'main_device_changed':
                APP.mainDeviceId = event.uniqueID;
                DeviceList.updateAllMainDeviceIndicators();
                break;
        }
    }

    APP.setLed = function(c, t) {
        const ledDot = document.getElementById('ledDot');
        const ledText = document.getElementById('ledText');
        if (ledDot) ledDot.className = 'led-dot ' + c;
        if (ledText) ledText.textContent = t;
    };

    APP.updateLevelBadge = function(l) {
        const levelBadge = document.getElementById('levelBadge');
        if (levelBadge) {
            levelBadge.textContent = l.toUpperCase();
            levelBadge.className = 'level-badge level-' + l;
            levelBadge.style.visibility = 'visible';
        }
    };

    APP.applyFeatureLevelUI = function(l) {
        APP.currentFeatureLevel = l;
        APP.updateLevelBadge(l);
        document.querySelectorAll('.pro-only').forEach(el => el.style.display = 'none');
        const lockBtn = document.getElementById('lockBtn');
        if (lockBtn) lockBtn.style.display = 'flex';
        const webAuthLabel = document.getElementById('webAuthLabel');
        if (webAuthLabel) webAuthLabel.style.display = 'flex';
        const card1Label = document.getElementById('card1Label');
        if (card1Label) card1Label.textContent = 'QLab 状态';
        const titleEl = document.getElementById('mainTitle');
        if (titleEl) titleEl.classList.toggle('pro-title', false);
    };

    APP.loadLicense = async function() {
        try {
            const res = await fetch(API + '/license');
            const data = await res.json();
            APP.applyFeatureLevelUI(data.featureLevel || 'basic');
            APP.trialActive = data.trialActive || false;
            APP.trialRemainingDays = data.remainingDays;
        } catch(e) {
            APP.applyFeatureLevelUI('basic');
            APP.trialActive = false;
            APP.trialRemainingDays = undefined;
        }
    };

    APP.loadIconConfig = async function() {
        try {
            const res = await fetch(API + '/device-icons');
            APP.deviceIconConfig = await res.json();
        } catch(e) {
            APP.deviceIconConfig = [];
        }
    };

    APP.getIconPath = function(device) {
        const workspace = device.workspace || '';
        const version = device.version || '';
        const combinedText = (workspace + ' ' + version).toLowerCase();

        const qlabVerMatch = combinedText.match(/qlab\s*(\d)/i);
        if (qlabVerMatch) {
            return `/img/qlab${qlabVerMatch[1]}.png`;
        }

        return '/img/qlab5.png';
    };

    APP.loadConfigs = async function() {
        const configSelect = document.getElementById('configSelect');
        const secondSelect = document.getElementById('secondConfigSelect');
        if (!configSelect || !secondSelect) return;
        try {
            const res = await fetch(API + '/list');
            const data = await res.json();
            APP.currentConfigs = data;
            function populate(sel) {
                sel.innerHTML = '';
                if (!data || data.length === 0) {
                    sel.innerHTML = '<option disabled>无可用配置</option>';
                    return;
                }
                const complete = data.filter(c => c.edition === 'complete');
                const free = data.filter(c => c.edition === 'free');
                complete.forEach(c => {
                    const opt = document.createElement('option');
                    opt.value = c.id; opt.textContent = c.title;
                    sel.appendChild(opt);
                });
                if (free.length > 0) {
                    const sep = document.createElement('option');
                    sep.disabled = true; sep.textContent = '────────';
                    sel.appendChild(sep);
                    free.forEach(c => {
                        const opt = document.createElement('option');
                        opt.value = c.id; opt.textContent = c.title;
                        sel.appendChild(opt);
                    });
                }
            }
            populate(configSelect);
            populate(secondSelect);
            APP.setLed('yellow', '就绪');
        } catch(e) {
            APP.setLed('red', '加载失败');
        }
    };

    APP.doConnect = async function(id, password) {
        const dev = APP.devices.find(d => d.uniqueID === id);
        if (!dev || APP.connectStateMap.get(id) === 'connecting') return;
        APP.connectStateMap.set(id, 'connecting');
        try {
            const res = await fetch(API + '/connect-device', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ uniqueID: id, password: password })
            });
            if (!res.ok) {
                const err = await res.json();
                APP.addErrorMessage(dev.workspace || id, err.error || '连接失败');
                APP.connectStateMap.set(id, 'failed');
                return;
            }
            APP.manualDisconnectSet.delete(id);
        } catch(e) {
            APP.connectStateMap.set(id, 'failed');
            APP.addErrorMessage(dev.workspace || id, '网络错误');
            return;
        }
        APP.pendingTimeouts.set(id, setTimeout(async () => {
            if (APP.connectStateMap.get(id) === 'connecting') APP.connectStateMap.set(id, 'failed');
            DeviceList.updateSingleButtonState(id);
            APP.pendingTimeouts.delete(id);
        }, 3000));
    };

    APP.doDisconnect = async function(id) {
        APP.manualDisconnectSet.add(id);
        APP.connectStateMap.delete(id);
        clearTimeout(APP.pendingTimeouts.get(id));
        APP.pendingTimeouts.delete(id);
        try { await fetch(API + '/disconnect-device', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ uniqueID: id }) }); } catch(e) {}
    };

    APP.addErrorMessage = function(name, reason) {
        const bad = reason && (reason.includes('badpass') || reason.includes('密码错误'));
        if (bad) {
            APP.errorMessages = [{ text: name + ': ' + reason, timestamp: Infinity, isPasswordError: true }];
            if (APP.errorTimer) { clearInterval(APP.errorTimer); APP.errorTimer = null; }
            APP.errorIndex = 0;
            HeaderCard.updateConfigDisplayStatus();
            return;
        }
        APP.errorMessages.push({ text: name + ': ' + reason, timestamp: Date.now() });
        if (!APP.errorTimer) APP.startErrorTimer();
    };

    APP.clearErrorMessages = function() {
        APP.errorMessages = [];
        APP.errorIndex = 0;
        if (APP.errorTimer) { clearInterval(APP.errorTimer); APP.errorTimer = null; }
        HeaderCard.updateConfigDisplayStatus();
    };

    APP.startErrorTimer = function() {
        if (APP.errorTimer) clearInterval(APP.errorTimer);
        APP.errorTimer = setInterval(() => {
            if (APP.errorMessages.length === 0) { clearInterval(APP.errorTimer); APP.errorTimer = null; HeaderCard.updateConfigDisplayStatus(); return; }
            const now = Date.now();
            APP.errorMessages = APP.errorMessages.filter(e => e.isPasswordError || (now - e.timestamp) < 300000);
            if (APP.errorMessages.length === 0) { clearInterval(APP.errorTimer); APP.errorTimer = null; HeaderCard.updateConfigDisplayStatus(); return; }
            APP.errorIndex = (APP.errorIndex + 1) % APP.errorMessages.length;
            HeaderCard.updateConfigDisplayStatus();
        }, 2000);
    };

    APP.stopOSC = async function() {
        try {
            await fetch(API + '/stop');
            APP.isRunning = false;
            APP.devices.forEach(d => { d.connected = false; });
            DeviceList.showPlaceholder();
            APP.deviceListRendered = false;
            APP.setLed('yellow', '已停止');
            HeaderCard.updateLogoByState();
            document.dispatchEvent(new CustomEvent('app-status-changed', { detail: { isRunning: false } }));
        } catch(e) {
            console.error('[停止错误]', e.message);
        }
    };

    setInterval(APP.refreshStatus, 1000);
})();