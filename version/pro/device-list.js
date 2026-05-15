var DeviceList = (function() {
    const deviceRowMap = new Map();
    let previousOnlineMap = new Map();

    // HTML 转义函数，防止 XSS 攻击（F001）
    function escapeHTML(str) {
        if (str === null || str === undefined) return '';
        const div = document.createElement('div');
        div.textContent = String(str);
        return div.innerHTML;
    }

    function init() {}

    class DeviceRow {
        constructor(device) {
            this.device = device;
            this.dom = null;
            this.disconnectConfirmTimer = null;
            this.isConfirmDisconnect = false;
            this.createDOM();
        }

        async createDOM() {
            const d = this.device;
            const id = d.uniqueID;
            const setting = await APP.loadDeviceSetting(id);
            const icon = APP.getIconPath(d);
            const isMain = (APP.mainDeviceId === id);
            const autoConnect = setting.autoConnect;
            const password = setting.password || '';

            const row = document.createElement('div');
            row.className = 'device-row';
            row.dataset.uniqueid = id;
            row.title = `工作区: ${escapeHTML(d.workspace) || '—'}\nID: ${escapeHTML(d.uniqueID)}\nIP: ${escapeHTML(d.ip)}\n版本: QLab ${escapeHTML(d.version) || '未知'}`;
            
            // 为basic版本设置不同的样式，free版不显示连接按钮
            const isFree = APP.currentFeatureLevel === 'free';
            const isBasic = APP.currentFeatureLevel === 'basic';
            const deviceActionClass = isFree ? 'device-action free-basic' : (isBasic ? 'device-action free-basic' : 'device-action');

            row.innerHTML = `
                <div class="device-radio" style="display:${APP.isRunning && APP.currentFeatureLevel === 'pro' ? 'block' : 'none'}">
                    <input type="radio" name="mainDevice" value="${escapeHTML(id)}" ${isMain ? 'checked' : ''} ${(!d.online && !isMain) ? 'disabled' : ''}>
                </div>
                <div class="device-left">
                    <div class="device-icon">
                        <img src="${icon}" onerror="console.error('[IMG] 图标加载失败:', '${icon}'); this.style.display='none'; this.nextElementSibling.style.display='flex';" style="display:block;">
                        <div class="fallback-icon fallback-qlab5" style="display:none; background:#8a6dff; border-radius:8px; width:34px; height:34px; align-items:center; justify-content:center; font-size:18px; font-weight:bold; color:white;">
                            ${(d.version || '').match(/(\d)/) ? (d.version.match(/(\d)/)[1]) : 'Q'}
                        </div>
                    </div>
                    <div class="device-info">
                        <div class="workspace-row"><span class="device-ws">${escapeHTML(d.workspace) || '—'}</span>${d.isLocal ? '<span class="local-badge">(本机)</span>' : ''}</div>
                        <div class="device-ip-line"><span>${escapeHTML(d.ip)}</span><span class="latency ${!d.online ? 'latency-dc' : (d.latency >= 0 ? (d.latency < 150 ? 'latency-green' : (d.latency < 200 ? 'latency-orange' : 'latency-red')) : 'latency-red')}">(${d.online ? (d.latency >= 0 ? d.latency.toFixed(1) + 'ms' : '—') : 'D/C'})</span>${d.version ? `<span class="version-tag">v${escapeHTML(d.version)}</span>` : ''}</div>
                    </div>
                </div>
                <div class="device-auto">
                    ${APP.currentFeatureLevel === 'pro' ? `<input type="checkbox" data-uniqueid="${escapeHTML(id)}" ${autoConnect ? 'checked' : ''}>` : ''}
                </div>
                ${!isFree ? `
                <div class="${deviceActionClass}">
                    <button class="action-btn" data-uniqueid="${escapeHTML(id)}">连接</button>
                </div>` : ''}
                ${APP.currentFeatureLevel === 'basic' || APP.currentFeatureLevel === 'pro' ? `
                <div class="device-password">
                    <input type="text" placeholder="密码" value="${escapeHTML(password)}" data-uniqueid="${escapeHTML(id)}" spellcheck="false" autocomplete="off" ${APP.isRunning ? '' : 'readonly'}>
                </div>` : ''}
            `;
            this.dom = row;
            this.bindEvents();
            this.updateButtonState();
            
            // 只为basic版本添加自动连接逻辑
            if (isBasic) {
                this.setupAutoReconnect();
            }
        }

        bindEvents() {
            const id = this.device.uniqueID;
            const row = this.dom;

            const radio = row.querySelector('.device-radio input');
            if (radio) {
                radio.addEventListener('change', async (e) => {
                    if (!APP.isRunning) return;
                    const nid = e.target.value;
                    if (nid !== APP.mainDeviceId) {
                        const oldMainDeviceId = APP.mainDeviceId;
                        APP.mainDeviceId = nid;
                        await fetch(APP.API + '/set-main-device', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ uniqueID: nid }) });

                        if (oldMainDeviceId) {
                            const oldSetting = await APP.loadDeviceSetting(oldMainDeviceId);
                            await APP.saveDeviceSetting(oldMainDeviceId, oldSetting.password, oldSetting.autoConnect, false);
                        }

                        const newSetting = await APP.loadDeviceSetting(nid);
                        await APP.saveDeviceSetting(nid, newSetting.password, newSetting.autoConnect, true);

                        updateAllMainDeviceIndicators();
                    }
                });
            }

            const autoCheck = row.querySelector('.device-auto input');
            if (autoCheck) {
                autoCheck.addEventListener('change', async (e) => {
                    const checked = e.target.checked;
                    const setting = await APP.loadDeviceSetting(id);
                    await APP.saveDeviceSetting(id, setting.password, checked, setting.isMainDevice);
                    if (checked && this.device.online && !this.device.connected) {
                        APP.manualDisconnectSet.delete(id);
                        APP.connectStateMap.delete(id);
                        this.performConnect();
                    }
                });
            }

            const actionBtn = row.querySelector('.action-btn');
            if (actionBtn) {
                actionBtn.addEventListener('click', async () => {
                    if (!APP.isRunning) return;
                    if (APP.connectStateMap.get(id) === 'connecting') return;
                    if (this.device.connected) {
                        if (this.isConfirmDisconnect) {
                            this.clearDisconnectConfirm();
                            await APP.doDisconnect(id);
                            const setting = await APP.loadDeviceSetting(id);
                            await APP.saveDeviceSetting(id, setting.password, false, setting.isMainDevice);
                            const autoCheck = row.querySelector('.device-auto input');
                            if (autoCheck) autoCheck.checked = false;
                        } else {
                            this.setDisconnectConfirm();
                        }
                    } else {
                        await this.performConnect();
                    }
                });
            }

            const pwdInput = row.querySelector('.device-password input');
            if (pwdInput) {
                pwdInput.addEventListener('input', async (e) => {
                    const setting = await APP.loadDeviceSetting(id);
                    await APP.saveDeviceSetting(id, e.target.value, setting.autoConnect, setting.isMainDevice);
                });
            }
        }

        setDisconnectConfirm() {
            this.isConfirmDisconnect = true;
            const btn = this.dom?.querySelector('.action-btn');
            if (btn) {
                btn.textContent = '确认断开';
                btn.classList.add('confirm-disconnect');
            }
            this.disconnectConfirmTimer = setTimeout(() => {
                this.clearDisconnectConfirm();
            }, 3000);
        }

        clearDisconnectConfirm() {
            this.isConfirmDisconnect = false;
            if (this.disconnectConfirmTimer) {
                clearTimeout(this.disconnectConfirmTimer);
                this.disconnectConfirmTimer = null;
            }
            const btn = this.dom?.querySelector('.action-btn');
            if (btn) {
                btn.classList.remove('confirm-disconnect');
                this.updateButtonState();
            }
        }

        async performConnect() {
            const id = this.device.uniqueID;
            const pwdInput = this.dom.querySelector('.device-password input');
            const pwd = pwdInput ? pwdInput.value : '';
            APP.connectStateMap.delete(id);
            await APP.doConnect(id, APP.currentFeatureLevel === 'free' ? '' : pwd);
            this.updateButtonState();
        }

        // 设置自动重连逻辑（仅free和basic版本）
        setupAutoReconnect() {
            if (APP.currentFeatureLevel !== 'free' && APP.currentFeatureLevel !== 'basic') return;
            
            const id = this.device.uniqueID;
            let reconnectTimer = null;
            
            // 检查连接状态并发起自动连接
            const checkConnection = async () => {
                if (!APP.isRunning) return;
                
                const row = deviceRowMap.get(id);
                if (row && row.device.online && !row.device.connected && APP.connectStateMap.get(id) !== 'connecting') {
                    // 只在设备在线但未连接且不在连接中的状态下尝试连接
                    await row.performConnect();
                }
            };
            
            // 初始检查
            checkConnection();
            
            // 每5秒检查一次连接状态
            reconnectTimer = setInterval(() => {
                checkConnection();
            }, 5000);
            
            // 保存定时器引用，以便在需要时清理
            this.reconnectTimer = reconnectTimer;
        }
        
        // 清理自动重连定时器
        clearAutoReconnect() {
            if (this.reconnectTimer) {
                clearInterval(this.reconnectTimer);
                this.reconnectTimer = null;
            }
        }
        
        updateButtonState() {
            const btn = this.dom?.querySelector('.action-btn');
            if (!btn) return;
            const id = this.device.uniqueID;
            const conn = this.device.connected === true;
            const ts = APP.connectStateMap.get(id);
            const off = this.device.online === false;

            if (this.isConfirmDisconnect && conn) {
                return;
            }

            let t = '连接', c = '';
            if (off) { t = '离线'; c = 'offline'; }
            else if (conn) { t = '断开'; c = 'connected'; }
            else if (ts === 'connecting') { t = '连接中'; c = 'connecting'; }
            else if (ts === 'failed') { t = '重试'; c = 'retry'; }

            btn.textContent = t;
            btn.className = 'action-btn ' + c + (this.isConfirmDisconnect ? ' confirm-disconnect' : '');
            if (c === 'connecting') {
                if (!btn.querySelector('.dots')) { const s = document.createElement('span'); s.className = 'dots'; btn.appendChild(s); }
            } else {
                const dots = btn.querySelector('.dots');
                if (dots) dots.remove();
            }
        }

        update() {
            const d = this.device;
            const row = this.dom;
            if (!row) return;

            const radioDiv = row.querySelector('.device-radio');
            if (radioDiv) {
                radioDiv.style.display = (APP.isRunning && APP.currentFeatureLevel === 'pro') ? 'block' : 'none';
                const radio = radioDiv.querySelector('input');
                if (radio) {
                    const isMain = (APP.mainDeviceId === d.uniqueID);
                    radio.checked = isMain;
                    radio.disabled = (!d.online && !isMain) || !APP.isRunning;
                }
            }

            const ws = row.querySelector('.device-ws');
            if (ws) ws.textContent = d.workspace || '—';
            const lat = row.querySelector('.latency');
            if (lat) {
                const v = d.online ? (d.latency >= 0 ? d.latency.toFixed(1) + 'ms' : '—') : 'D/C';
                lat.textContent = '(' + v + ')';
                lat.className = 'latency ' + (!d.online ? 'latency-dc' : (d.latency >= 0 ? (d.latency < 150 ? 'latency-green' : (d.latency < 200 ? 'latency-orange' : 'latency-red')) : 'latency-red'));
            }
            this.updateButtonState();
        }
    }

    function updateFooterNote() {
        const footerNote = document.querySelector('.footer-note');
        if (footerNote) {
            footerNote.style.display = APP.devices.length === 0 ? 'none' : '';
        }
    }

    function onDeviceOnline(uniqueID, data) {
        let row = deviceRowMap.get(uniqueID);
        const now = Date.now();
        if (row) {
            row.device.online = true;
            row.device.lastSeenTime = now;
            Object.assign(row.device, data);
            APP.connectStateMap.delete(uniqueID);
            row.update();
        } else {
            const newDev = {
                uniqueID: uniqueID,
                online: true,
                connected: false,
                lastSeenTime: now,
                ...data
            };
            APP.devices.push(newDev);
            row = new DeviceRow(newDev);
            row.createDOM().then(() => {
                deviceRowMap.set(uniqueID, row);
                const list = document.getElementById('deviceList');
                if (list) {
                    const placeholder = list.querySelector('.no-device-hint');
                    if (placeholder) placeholder.remove();

                    row.dom.style.opacity = '0';
                    row.dom.style.transition = 'opacity 0.3s ease';
                    list.appendChild(row.dom);

                    setTimeout(() => { row.dom.style.opacity = '1'; }, 50);
                }
            });
        }

        const wasOnline = previousOnlineMap.get(uniqueID) || false;
        if (!wasOnline) {
            APP.manualDisconnectSet.delete(uniqueID);
            if (APP.isRunning && APP.currentFeatureLevel === 'pro') {
                APP.loadDeviceSetting(uniqueID).then(setting => {
                    if (setting.autoConnect && !row.device.connected) {
                        row.performConnect();
                    }
                });
            }
        }

        previousOnlineMap.set(uniqueID, true);
        updateFooterNote();
        
        // 设备上线后重新排序列表
        reorderDeviceList();
    }

    function onDeviceOffline(uniqueID) {
        const row = deviceRowMap.get(uniqueID);
        if (row) {
            row.device.online = false;
            row.device.connected = false;
            row.clearDisconnectConfirm();
            row.update();
        }
        previousOnlineMap.delete(uniqueID);
        updateFooterNote();
        
        // 设备离线后重新排序列表
        reorderDeviceList();
    }

    function onDeviceConnected(uniqueID) {
        const row = deviceRowMap.get(uniqueID);
        if (row) {
            row.device.connected = true;
            row.updateButtonState();
        }
        // 设备连接后重新排序列表
        reorderDeviceList();
    }

    function onDeviceDisconnected(uniqueID) {
        const row = deviceRowMap.get(uniqueID);
        if (row) {
            row.device.connected = false;
            row.clearDisconnectConfirm();
            row.updateButtonState();
        }
        // 设备断开后重新排序列表
        reorderDeviceList();
    }

    function onDeviceUpdated(uniqueID, changes) {
        const row = deviceRowMap.get(uniqueID);
        if (row) {
            Object.assign(row.device, changes);
            row.update();
        }
    }

    function updateAllMainDeviceIndicators() {
        deviceRowMap.forEach((row, id) => {
            const radioDiv = row.dom?.querySelector('.device-radio');
            if (radioDiv) {
                const radio = radioDiv.querySelector('input');
                if (radio) {
                    radio.checked = (APP.mainDeviceId === id);
                    radio.disabled = (!row.device.online && APP.mainDeviceId !== id) || !APP.isRunning;
                }
            }
        });
        
        // 主设备变化后重新排序列表
        reorderDeviceList();
    }
    
    function reorderDeviceList() {
        if (!APP.deviceListRendered) return;
        
        // 应用相同的排序规则
        const sorted = [...APP.devices].sort((a,b) => {
            // 主设备优先
            if (a.uniqueID === APP.mainDeviceId && b.uniqueID !== APP.mainDeviceId) return -1;
            if (a.uniqueID !== APP.mainDeviceId && b.uniqueID === APP.mainDeviceId) return 1;
            
            // 在线设备优先于离线设备
            if (a.online && !b.online) return -1;
            if (!a.online && b.online) return 1;
            
            // 在线设备按上线先后顺序排序（lastSeenTime升序）
            return (a.lastSeenTime || 0) - (b.lastSeenTime || 0);
        });
        
        // 重新排列DOM元素
        const list = document.getElementById('deviceList');
        if (list) {
            sorted.forEach(device => {
                const row = deviceRowMap.get(device.uniqueID);
                if (row && row.dom) {
                    list.appendChild(row.dom);
                }
            });
        }
    }

    function updateSingleButtonState(id) {
        const row = deviceRowMap.get(id);
        if (row) row.updateButtonState();
    }

    async function render() {
        const dynamicArea = document.getElementById('dynamicArea');
        if (!dynamicArea) return;
        
        // 清理所有定时器
        deviceRowMap.forEach(row => {
            row.clearAutoReconnect();
        });
        
        dynamicArea.innerHTML = '';
        deviceRowMap.clear();
        previousOnlineMap.clear();

        const spw = (APP.currentFeatureLevel === 'basic' || APP.currentFeatureLevel === 'pro');
        const sauto = (APP.currentFeatureLevel === 'pro');
        const isPro = APP.currentFeatureLevel === 'pro';
        const isFreeOrBasic = APP.currentFeatureLevel === 'free' || APP.currentFeatureLevel === 'basic';

        let onlineTitleClass = 'online-title';
        if (isPro) onlineTitleClass += ' pro-gold-flow';

        let headerHtml = `<div class="device-header-row"><span class="${onlineTitleClass}">在线设备</span><div class="header-spacer"></div>`;
        if (sauto) headerHtml += '<div class="col-auto-header">自动连接</div>';
        headerHtml += `<div class="col-search-header"><button class="scan-btn" id="scanBtnHeader" style="display:${sauto ? 'inline-flex' : 'none'}">🔍 搜索</button></div>`;
        if (spw) headerHtml += '<div class="col-password-header">OSC密码</div>';
        headerHtml += '</div><div class="device-list" id="deviceList"></div>';
        // 只在basic和pro版本显示密码提示
        if (spw && APP.currentFeatureLevel !== 'free') headerHtml += '<div class="footer-note" style="display:none">* 请输入OSC消息密码，如无密码则留空。</div>';
        
        // 添加CSS样式到headerHtml中
        headerHtml = `<style>
            /* 确保free和basic版本的设备行布局正确 */
            .device-row {
                display: flex !important;
                align-items: center !important;
                gap: 6px;
            }
            .device-left {
                flex: 1;
                min-width: 0;
            }
            /* Free版本：按钮单独靠右 */
            .device-row:has(.device-action.free-basic):not(:has(.device-password)) .device-action.free-basic {
                margin-left: auto !important;
                flex-shrink: 0;
            }
            /* Basic版本：密码框和按钮都靠右 */
            .device-row:has(.device-action.free-basic):has(.device-password) {
                justify-content: space-between;
            }
            .device-row:has(.device-action.free-basic):has(.device-password) .device-action.free-basic {
                margin-left: 10px;
                flex-shrink: 0;
            }
            .device-row:has(.device-action.free-basic):has(.device-password) .device-password {
                margin-left: auto;
                flex-shrink: 0;
            }
        </style>` + headerHtml;
        
        dynamicArea.innerHTML = headerHtml;

        const deviceListEl = document.getElementById('deviceList');

        const headerRow = document.querySelector('.device-header-row');
        const footerNote = document.querySelector('.footer-note');

        if (!APP.devices.length) {
            deviceListEl.innerHTML = '<div class="no-device-hint">未发现支持OSC的设备</div>';
            if (headerRow) headerRow.style.display = '';
            if (footerNote) footerNote.style.display = 'none';
        } else {
            if (headerRow) headerRow.style.display = '';
            if (footerNote) footerNote.style.display = spw ? '' : 'none';

            // 排序规则：
            // 1. 主设备无论在线离线都排第一位
            // 2. 在线设备靠前，离线设备靠后
            // 3. 在线设备以上线先后顺序为准（lastSeenTime升序）
            const sorted = [...APP.devices].sort((a,b) => {
                // 主设备优先
                if (a.uniqueID === APP.mainDeviceId && b.uniqueID !== APP.mainDeviceId) return -1;
                if (a.uniqueID !== APP.mainDeviceId && b.uniqueID === APP.mainDeviceId) return 1;
                
                // 在线设备优先于离线设备
                if (a.online && !b.online) return -1;
                if (!a.online && b.online) return 1;
                
                // 在线设备按上线先后顺序排序（lastSeenTime升序）
                return (a.lastSeenTime || 0) - (b.lastSeenTime || 0);
            });
            const rows = await Promise.all(sorted.map(async d => {
                const row = new DeviceRow(d);
                await row.createDOM();
                return row;
            }));

            rows.forEach(row => {
                if (row.dom) {
                    deviceRowMap.set(row.device.uniqueID, row);
                    row.dom.style.opacity = '0';
                    row.dom.style.transition = 'opacity 0.3s ease';
                    deviceListEl.appendChild(row.dom);
                }
            });

            for (let i = 0; i < rows.length; i++) {
                await new Promise(resolve => setTimeout(resolve, 300));
                if (rows[i].dom) rows[i].dom.style.opacity = '1';
            }
        }

        const scanBtn = document.getElementById('scanBtnHeader');
        if (scanBtn) {
            scanBtn.removeEventListener('click', scanBtn.__clickHandler);
            scanBtn.__clickHandler = async () => { await fetch(APP.API + '/scan'); };
            scanBtn.addEventListener('click', scanBtn.__clickHandler);
        }

        APP.deviceListRendered = true;
        APP.devices.forEach(d => previousOnlineMap.set(d.uniqueID, d.online));
        updateFooterNote();

        if (APP.isRunning && APP.currentFeatureLevel === 'pro') {
            initialAutoConnect();
        }
    }

    async function initialAutoConnect() {
        if (!APP.isRunning || APP.currentFeatureLevel !== 'pro') return;

        let currentMainDeviceOnline = false;
        if (APP.mainDeviceId) {
            const mainDev = APP.devices.find(d => d.uniqueID === APP.mainDeviceId);
            currentMainDeviceOnline = !!(mainDev && mainDev.online && mainDev.connected);
        }

        if (!currentMainDeviceOnline) {
            for (const d of APP.devices) {
                const setting = await APP.loadDeviceSetting(d.uniqueID);
                if (setting.isMainDevice) {
                    APP.mainDeviceId = d.uniqueID;
                    await fetch(APP.API + '/set-main-device', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ uniqueID: d.uniqueID })
                    });
                    updateAllMainDeviceIndicators();
                    break;
                }
            }
        }

        for (const d of APP.devices) {
            if (d.online && !d.connected && !APP.manualDisconnectSet.has(d.uniqueID)) {
                const setting = await APP.loadDeviceSetting(d.uniqueID);
                if (setting.autoConnect) {
                    const row = deviceRowMap.get(d.uniqueID);
                    if (row) await row.performConnect();
                }
            }
        }
    }

    function showPlaceholder() {
        const dynamicArea = document.getElementById('dynamicArea');
        const headerRow = document.querySelector('.device-header-row');
        const footerNote = document.querySelector('.footer-note');

        if (headerRow) {
            headerRow.style.opacity = '0';
            headerRow.style.transition = 'opacity 0.3s ease';
        }
        if (footerNote) {
            footerNote.style.opacity = '0';
            footerNote.style.transition = 'opacity 0.3s ease';
        }

        const deviceRows = deviceRowMap.values();
        const rowsArray = Array.from(deviceRows).map(r => r.dom).filter(d => d);
        rowsArray.forEach(row => {
            row.style.opacity = '0';
            row.style.transition = 'opacity 0.3s ease';
        });

        setTimeout(() => {
            if (dynamicArea && APP.originalPlaceholder) {
                dynamicArea.innerHTML = '';
                dynamicArea.appendChild(APP.originalPlaceholder.cloneNode(true));
                deviceRowMap.clear();
                previousOnlineMap.clear();
            }
        }, 300);
    }

    return {
        init,
        render,
        initialAutoConnect,
        onDeviceOnline,
        onDeviceOffline,
        onDeviceConnected,
        onDeviceDisconnected,
        onDeviceUpdated,
        updateAllMainDeviceIndicators,
        updateSingleButtonState,
        showPlaceholder
    };
})();