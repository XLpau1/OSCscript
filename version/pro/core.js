window.APP = {};

(function() {
    const { ipcRenderer } = require('electron');
    window.ipcRenderer = ipcRenderer;

    // 从 window 注入的变量获取 Token 和端口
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
    APP.currentFeatureLevel = 'pro';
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
    APP.ecgEnabled = true; // 心电图默认启用
    APP._initialized = false;
    const PRESETS = {
        default: [
            { panelBg: '#1a2130', cardBg: '#121822', configBg: '#1a212e', cardBorder: '#2c3445', textMuted: '#8a97ae' },
            { panelBg: '#4a1e1e', cardBg: '#5e2828', configBg: '#451c1c', cardBorder: '#b84040', textMuted: '#f2b0b0' },
            { panelBg: '#5e3a1a', cardBg: '#784a22', configBg: '#553316', cardBorder: '#c06e2e', textMuted: '#f8c290' },
            { panelBg: '#1e4a1e', cardBg: '#286028', configBg: '#1c441c', cardBorder: '#4c9e4c', textMuted: '#a0d8a0' },
            { panelBg: '#1a3e3e', cardBg: '#225252', configBg: '#183a3a', cardBorder: '#3d9696', textMuted: '#88d8d8' },
            { panelBg: '#1e324a', cardBg: '#284060', configBg: '#1b2d44', cardBorder: '#4e78a8', textMuted: '#a0c4e0' },
            { panelBg: '#3a1e4a', cardBg: '#4e2860', configBg: '#351c44', cardBorder: '#8349a8', textMuted: '#c8a0e0' }
        ],
        dark: [
            { panelBg: '#0f1419', cardBg: '#0a0e12', configBg: '#0d1217', cardBorder: '#1e2833', textMuted: '#6a7a8a' },
            { panelBg: '#1a1010', cardBg: '#241414', configBg: '#180e0e', cardBorder: '#4a2020', textMuted: '#a07070' },
            { panelBg: '#1a140e', cardBg: '#241a12', configBg: '#18120c', cardBorder: '#4a3020', textMuted: '#a08060' },
            { panelBg: '#101a10', cardBg: '#142414', configBg: '#0e180e', cardBorder: '#204a20', textMuted: '#70a070' },
            { panelBg: '#0e1a1a', cardBg: '#122424', configBg: '#0c1818', cardBorder: '#204a4a', textMuted: '#60a0a0' },
            { panelBg: '#10141a', cardBg: '#141a24', configBg: '#0e1218', cardBorder: '#20304a', textMuted: '#6080a0' },
            { panelBg: '#1a101a', cardBg: '#241424', configBg: '#180e18', cardBorder: '#4a204a', textMuted: '#a070a0' }
        ],
        neon: [
            { panelBg: '#000000', cardBg: '#0a0a0a', configBg: '#050505', cardBorder: '#ff0066', textMuted: '#ff66aa' },
            { panelBg: '#000508', cardBg: '#001010', configBg: '#000a0a', cardBorder: '#00ffff', textMuted: '#66ffff' },
            { panelBg: '#0a0000', cardBg: '#140000', configBg: '#0f0000', cardBorder: '#ff3300', textMuted: '#ff8866' },
            { panelBg: '#000000', cardBg: '#001400', configBg: '#000f00', cardBorder: '#00ff00', textMuted: '#66ff66' },
            { panelBg: '#080800', cardBg: '#121200', configBg: '#0a0a00', cardBorder: '#ffff00', textMuted: '#ffff66' },
            { panelBg: '#0a0500', cardBg: '#140a00', configBg: '#0f0800', cardBorder: '#ff9900', textMuted: '#ffcc66' },
            { panelBg: '#050010', cardBg: '#0a0020', configBg: '#080018', cardBorder: '#aa00ff', textMuted: '#cc66ff' }
        ],
        cyber: [
            { panelBg: '#001a1a', cardBg: '#001212', configBg: '#001616', cardBorder: '#00f0ff', textMuted: '#00b8d4' },
            { panelBg: '#1a001a', cardBg: '#120012', configBg: '#160016', cardBorder: '#ff00ff', textMuted: '#d500f9' },
            { panelBg: '#001a00', cardBg: '#001200', configBg: '#001600', cardBorder: '#00ff41', textMuted: '#00e676' },
            { panelBg: '#1a1400', cardBg: '#120e00', configBg: '#161000', cardBorder: '#ffea00', textMuted: '#ffd600' },
            { panelBg: '#1a0005', cardBg: '#120003', configBg: '#160004', cardBorder: '#ff0040', textMuted: '#ff1744' },
            { panelBg: '#0a001a', cardBg: '#060012', configBg: '#080016', cardBorder: '#b300ff', textMuted: '#7c4dff' },
            { panelBg: '#111118', cardBg: '#0a0a10', configBg: '#0e0e14', cardBorder: '#e0e0e0', textMuted: '#9e9e9e' }
        ],
        tech: [
            { panelBg: '#161a22', cardBg: '#0e1218', configBg: '#141820', cardBorder: '#2a3440', textMuted: '#7a8a9a' },
            { panelBg: '#1a1624', cardBg: '#120e1a', configBg: '#181420', cardBorder: '#3a2a50', textMuted: '#8a7aa0' },
            { panelBg: '#162024', cardBg: '#0e161a', configBg: '#141c20', cardBorder: '#2a4050', textMuted: '#7a9aa0' },
            { panelBg: '#14241a', cardBg: '#0c1a12', configBg: '#122016', cardBorder: '#2a503a', textMuted: '#6ab08a' },
            { panelBg: '#1a1a16', cardBg: '#12120e', configBg: '#181814', cardBorder: '#3a3a2a', textMuted: '#9a9a7a' },
            { panelBg: '#161824', cardBg: '#0e101a', configBg: '#141620', cardBorder: '#2a3050', textMuted: '#7a80a0' },
            { panelBg: '#201620', cardBg: '#180e18', configBg: '#1c141c', cardBorder: '#402a40', textMuted: '#a07aa0' }
        ],
        elegant: [
            { panelBg: '#221a14', cardBg: '#1a120e', configBg: '#1e1612', cardBorder: '#403020', textMuted: '#a08a6a' },
            { panelBg: '#2a1618', cardBg: '#201012', configBg: '#261416', cardBorder: '#502030', textMuted: '#b07a8a' },
            { panelBg: '#2a2014', cardBg: '#201810', configBg: '#261c12', cardBorder: '#504020', textMuted: '#b09a6a' },
            { panelBg: '#242614', cardBg: '#1a200e', configBg: '#202212', cardBorder: '#405020', textMuted: '#9ab06a' },
            { panelBg: '#222414', cardBg: '#1a1c0e', configBg: '#1e2012', cardBorder: '#404a20', textMuted: '#9aa86a' },
            { panelBg: '#201a20', cardBg: '#18121a', configBg: '#1c161e', cardBorder: '#403050', textMuted: '#8a7aa0' },
            { panelBg: '#2a1a22', cardBg: '#20101a', configBg: '#26141e', cardBorder: '#503045', textMuted: '#b07a9a' }
        ]
    };

    let currentPreset = localStorage.getItem('proPreset') || 'default';
    if (!PRESETS[currentPreset]) {
        if (currentPreset === 'cyber') {
            currentPreset = 'neon';
            localStorage.setItem('proPreset', 'neon');
        } else {
            currentPreset = 'default';
            localStorage.setItem('proPreset', 'default');
        }
    }
    window.PRO_THEMES = PRESETS[currentPreset];
    let currentThemeIndex = parseInt(localStorage.getItem('proThemeIndex') || '0', 10);

    window.applyProTheme = function(index) {
        const t = window.PRO_THEMES[index];
        document.documentElement.style.setProperty('--panel-bg', t.panelBg);
        document.documentElement.style.setProperty('--card-bg', t.cardBg);
        document.documentElement.style.setProperty('--config-bg', t.configBg);
        document.documentElement.style.setProperty('--card-border', t.cardBorder);
        document.documentElement.style.setProperty('--text-muted', t.textMuted);
        localStorage.setItem('proThemeIndex', index);
        const badge = document.getElementById('levelBadge');
        if (badge) badge.title = '点击切换主题 (' + (index + 1) + '/7)';
    };

    window.switchPreset = function(presetName) {
        if (!PRESETS[presetName]) return;
        currentPreset = presetName;
        window.PRO_THEMES = PRESETS[presetName];
        localStorage.setItem('proPreset', presetName);
        if (currentThemeIndex >= window.PRO_THEMES.length) currentThemeIndex = 0;
        window.applyProTheme(currentThemeIndex);
        const badge = document.getElementById('levelBadge');
        if (badge) badge.title = '套装: ' + presetName + ' | 点击切换主题 (' + (currentThemeIndex + 1) + '/' + window.PRO_THEMES.length + ')';
    };

    let ws = null;
    let wsReconnectTimer = null;

    // 封装 fetch，自动添加 Token 头，并且重写全局 fetch！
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
    
    // 心电图设置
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
        // 添加 Token 查询参数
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

    // 轮询卡片状态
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
            
            // 如果服务状态发生变化，触发事件
            if (wasRunning !== APP.isRunning) {
                console.log('Core: Service status changed from', wasRunning, 'to', APP.isRunning);
                document.dispatchEvent(new CustomEvent('app-status-changed', { detail: { isRunning: APP.isRunning } }));
            }

            if (APP.currentFeatureLevel === 'basic' && APP.devices.length > 0 && !APP.mainDeviceId) {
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

    // WebSocket 事件处理，仅处理设备相关增量更新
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
                console.log('[core.js] 收到 cue_lists 事件，cues:', event.data?.length || 0);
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

    // 原有工具函数保持不变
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
            if (l === 'pro') {
                levelBadge.classList.add('level-pro-ultimate');
            }
            levelBadge.style.visibility = 'visible';
        }
    };
    APP.applyFeatureLevelUI = function(l) {
        APP.currentFeatureLevel = l;
        APP.updateLevelBadge(l);
        document.querySelectorAll('.pro-only').forEach(el => el.style.display = (l === 'pro' ? 'block' : 'none'));
        const scanBtn = document.getElementById('scanBtnHeader');
        if (scanBtn) scanBtn.style.display = (l === 'pro' ? 'inline-flex' : 'none');
        const lockBtn = document.getElementById('lockBtn');
        if (lockBtn) lockBtn.style.display = (l === 'basic' || l === 'pro') ? 'flex' : 'none';
        const webAuthLabel = document.getElementById('webAuthLabel');
        if (webAuthLabel) webAuthLabel.style.display = (l === 'basic' || l === 'pro') ? 'flex' : 'none';
        const dualSection = document.getElementById('dualSection');
        if (dualSection && l !== 'pro') dualSection.classList.remove('visible');
        const card1Label = document.getElementById('card1Label');
        if (card1Label) card1Label.textContent = l === 'pro' ? '已连接设备' : (l === 'basic' ? 'QLab 状态' : '状态');
        const titleEl = document.getElementById('mainTitle');
        if (titleEl) titleEl.classList.toggle('pro-title', l === 'pro');

        if (l === 'pro') {
            window.applyProTheme(currentThemeIndex);
            localStorage.setItem('lastFeatureLevel', 'pro');
            const badge = document.getElementById('levelBadge');
            if (badge) {
                badge.style.cursor = 'pointer';
                badge.title = '套装: ' + currentPreset + ' | 点击切换主题 (' + (currentThemeIndex + 1) + '/' + window.PRO_THEMES.length + ')';
            }
            const upgradeBtn = document.getElementById('upgradeBtn');
            if (upgradeBtn) upgradeBtn.style.display = APP.trialActive ? '' : 'none';
        }
    };

    APP.loadLicense = async function() {
        try {
            const res = await fetch(API + '/license');
            const data = await res.json();
            APP.applyFeatureLevelUI(data.featureLevel || 'free');
            APP.trialActive = data.trialActive || false;
            APP.trialRemainingDays = data.remainingDays;

            const upgradeBtn = document.getElementById('upgradeBtn');
            if (upgradeBtn) upgradeBtn.style.display = APP.trialActive ? '' : 'none';
        } catch(e) {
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
        
        console.log('[DEBUG] 查找图标:', combinedText);
        
        // 先根据版本号匹配：QLab 5 -> qlab5.png，QLab 4 -> qlab4.png，等等
        const qlabVerMatch = combinedText.match(/qlab\s*(\d)/i);
        if (qlabVerMatch) {
            const majorVer = qlabVerMatch[1];
            const versionIcon = `/img/qlab${majorVer}.png`;
            console.log('[DEBUG] 匹配版本图标:', versionIcon);
            return versionIcon;
        }
        
        // 默认图标
        console.log('[DEBUG] 使用默认图标');
        return '/img/qlab5.png';
    };

    APP.loadConfigs = async function() {
        const configSelect = document.getElementById('configSelect');
        const secondSelect = document.getElementById('secondConfigSelect');
        if (!configSelect) {
            console.error('[ConfigPanel] configSelect 元素未找到，HTML组件可能未加载完成');
            return;
        }
        if (!secondSelect) {
            console.error('[ConfigPanel] secondConfigSelect 元素未找到，HTML组件可能未加载完成');
            return;
        }
        try {
            console.log('[ConfigPanel] 开始加载配置列表...');
            const res = await fetch(API + '/list');
            const data = await res.json();
            APP.currentConfigs = data;
            console.log('[ConfigPanel] API返回配置数量:', data.length);
            function populate(sel) {
                sel.innerHTML = '';
                if (!data || data.length === 0) {
                    console.log('[ConfigPanel] 没有可用配置');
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
            console.error('[ConfigPanel] 加载配置失败:', e.message);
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

    // 启动轮询
    setInterval(APP.refreshStatus, 1000);

    document.addEventListener('click', function(e) {
        if ((e.target.id === 'levelBadge' || e.target.closest('#levelBadge')) && APP.currentFeatureLevel === 'pro') {
            currentThemeIndex = (currentThemeIndex + 1) % window.PRO_THEMES.length;
            window.applyProTheme(currentThemeIndex);
        }
    });

    const themeContextMenu = document.getElementById('themeContextMenu');
    if (themeContextMenu) {
        document.addEventListener('contextmenu', function(e) {
            if ((e.target.id === 'levelBadge' || e.target.closest('#levelBadge')) && APP.currentFeatureLevel === 'pro') {
                e.preventDefault();
                const rect = e.target.getBoundingClientRect();
                themeContextMenu.style.display = 'block';
                themeContextMenu.style.left = (rect.left + window.scrollX) + 'px';
                themeContextMenu.style.top = (rect.bottom + window.scrollY) + 'px';
            } else if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.classList.contains('form-input')) {
            } else {
                themeContextMenu.style.display = 'none';
            }
        });

        themeContextMenu.addEventListener('click', function(e) {
            e.stopPropagation();
            const li = e.target.closest('li');
            if (li) {
                const preset = li.dataset.preset;
                window.switchPreset(preset);
                themeContextMenu.style.display = 'none';
            }
        });

        document.addEventListener('click', function(e) {
            if (!themeContextMenu.contains(e.target)) themeContextMenu.style.display = 'none';
        });
    }

    const lastFeatureLevel = localStorage.getItem('lastFeatureLevel');
    if (lastFeatureLevel === 'pro') {
        window.applyProTheme(currentThemeIndex);
    }
})();