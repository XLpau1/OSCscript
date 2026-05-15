var DeviceList = (function() {
    const deviceRowMap = new Map();
    let previousOnlineMap = new Map();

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
            const icon = APP.getIconPath(d);
            const versionText = d.version ? 'QLab v' + d.version : '';

            const row = document.createElement('div');
            row.className = 'device-row';
            row.dataset.uniqueid = id;
            row.title = `工作区: ${escapeHTML(d.workspace) || '—'}\nID: ${escapeHTML(d.uniqueID)}\nIP: ${escapeHTML(d.ip)}\n版本: ${versionText || '未知'}`;

            row.innerHTML = `
                <div class="device-left">
                    <div class="device-icon">
                        <img src="${icon}" onerror="console.error('[IMG] 图标加载失败:', '${icon}'); this.style.display='none'; this.nextElementSibling.style.display='flex';" style="display:block;">
                        <div class="fallback-icon fallback-qlab5" style="display:none; background:#8a6dff; border-radius:8px; width:34px; height:34px; align-items:center; justify-content:center; font-size:18px; font-weight:bold; color:white;">
                            ${(d.version || '').match(/(\d)/) ? (d.version.match(/(\d)/)[1]) : 'Q'}
                        </div>
                    </div>
                    <div class="device-info">
                        <div class="workspace-row"><span class="device-ws">${escapeHTML(d.workspace) || '—'}</span>${d.isLocal ? '<span class="local-badge">(本机)</span>' : ''}</div>
                        <div class="device-ip-line">
                            <span>${escapeHTML(d.ip)}</span>
                            <span class="latency" style="display:none"></span>
                            ${versionText ? `<span class="version-tag">${escapeHTML(versionText)}</span>` : ''}
                        </div>
                    </div>
                </div>
                <div class="device-guardian">
                    <span class="guard-dot ${d.online ? 'online' : 'offline'}"></span>
                    <span class="guard-text">${d.online ? '守护中' : '未守护'}</span>
                </div>
            `;
            this.dom = row;
        }

        update() {
            const d = this.device;
            const row = this.dom;
            if (!row) return;

            const ws = row.querySelector('.device-ws');
            if (ws) ws.textContent = d.workspace || '—';

            const guardDot = row.querySelector('.guard-dot');
            const guardText = row.querySelector('.guard-text');
            if (guardDot && guardText) {
                guardDot.className = 'guard-dot ' + (d.online ? 'online' : 'offline');
                guardText.textContent = d.online ? '守护中' : '未守护';
            }
        }
    }

    function updateFooterNote() {
        const footerNote = document.querySelector('.footer-note');
        if (footerNote) { footerNote.style.display = 'none'; }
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
            const newDev = { uniqueID: uniqueID, online: true, connected: false, lastSeenTime: now, ...data };
            APP.devices.push(newDev);
            row = new DeviceRow(newDev);
            row.createDOM();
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
        }

        const wasOnline = previousOnlineMap.get(uniqueID) || false;
        if (!wasOnline) { APP.manualDisconnectSet.delete(uniqueID); }
        previousOnlineMap.set(uniqueID, true);
        updateFooterNote();
        reorderDeviceList();
    }

    function onDeviceOffline(uniqueID) {
        const row = deviceRowMap.get(uniqueID);
        if (row) { row.device.online = false; row.device.connected = false; row.update(); }
        previousOnlineMap.delete(uniqueID);
        updateFooterNote();
        reorderDeviceList();
    }

    function onDeviceConnected(uniqueID) {
        const row = deviceRowMap.get(uniqueID);
        if (row) { row.device.connected = true; }
        reorderDeviceList();
    }

    function onDeviceDisconnected(uniqueID) {
        const row = deviceRowMap.get(uniqueID);
        if (row) { row.device.connected = false; }
        reorderDeviceList();
    }

    function onDeviceUpdated(uniqueID, changes) {
        const row = deviceRowMap.get(uniqueID);
        if (row) { Object.assign(row.device, changes); row.update(); }
    }

    function reorderDeviceList() {
        if (!APP.deviceListRendered) return;
        const sorted = [...APP.devices].sort((a,b) => {
            if (a.uniqueID === APP.mainDeviceId && b.uniqueID !== APP.mainDeviceId) return -1;
            if (a.uniqueID !== APP.mainDeviceId && b.uniqueID === APP.mainDeviceId) return 1;
            if (a.online && !b.online) return -1;
            if (!a.online && b.online) return 1;
            return (a.lastSeenTime || 0) - (b.lastSeenTime || 0);
        });
        const list = document.getElementById('deviceList');
        if (list) { sorted.forEach(device => { const row = deviceRowMap.get(device.uniqueID); if (row && row.dom) list.appendChild(row.dom); }); }
    }

    async function render() {
        const dynamicArea = document.getElementById('dynamicArea');
        if (!dynamicArea) return;

        dynamicArea.innerHTML = '';
        deviceRowMap.clear();
        previousOnlineMap.clear();

        let headerHtml = `<div class="device-header-row"><span class="online-title">在线设备</span><div class="header-spacer"></div></div><div class="device-list" id="deviceList"></div>`;

        headerHtml = `<style>
            .device-row { display:flex !important; align-items:center !important; gap:10px; }
            .device-left { flex:1; min-width:0; }
            .device-guardian { display:flex; align-items:center; gap:6px; flex-shrink:0; margin-left:auto; padding:4px 12px; background:var(--card-bg,#151c28); border-radius:14px; border:1px solid var(--card-border,#3a4458); }
            .guard-dot { width:6px; height:6px; border-radius:50%; display:inline-block; }
            .guard-dot.online { background:#3fb950; box-shadow:0 0 6px #3fb950; }
            .guard-dot.offline { background:#6e7681; }
            .guard-text { font-size:11px; color:var(--text-muted,#8a97ae); }
            .version-tag { font-size:10px; background:#1a3a2a; color:#3fb950; padding:1px 7px; border-radius:8px; margin-left:6px; font-weight:500; }
        </style>` + headerHtml;

        dynamicArea.innerHTML = headerHtml;
        const deviceListEl = document.getElementById('deviceList');
        const headerRow = document.querySelector('.device-header-row');

        if (!APP.devices.length) {
            deviceListEl.innerHTML = '<div class="no-device-hint">未发现支持OSC的设备</div>';
            if (headerRow) headerRow.style.display = '';
        } else {
            if (headerRow) headerRow.style.display = '';

            const sorted = [...APP.devices].sort((a,b) => {
                if (a.uniqueID === APP.mainDeviceId && b.uniqueID !== APP.mainDeviceId) return -1;
                if (a.uniqueID !== APP.mainDeviceId && b.uniqueID === APP.mainDeviceId) return 1;
                if (a.online && !b.online) return -1;
                if (!a.online && b.online) return 1;
                return (a.lastSeenTime || 0) - (b.lastSeenTime || 0);
            });

            for (const d of sorted) {
                const row = new DeviceRow(d);
                deviceRowMap.set(d.uniqueID, row);
                row.dom.style.opacity = '0';
                row.dom.style.transition = 'opacity 0.3s ease';
                deviceListEl.appendChild(row.dom);
                await new Promise(resolve => setTimeout(resolve, 300));
                row.dom.style.opacity = '1';
            }
        }

        APP.deviceListRendered = true;
        APP.devices.forEach(d => previousOnlineMap.set(d.uniqueID, d.online));
        updateFooterNote();
    }

    function showPlaceholder() {
        const dynamicArea = document.getElementById('dynamicArea');
        const headerRow = document.querySelector('.device-header-row');
        if (headerRow) { headerRow.style.opacity = '0'; headerRow.style.transition = 'opacity 0.3s ease'; }
        const rowsArray = Array.from(deviceRowMap.values()).map(r => r.dom).filter(d => d);
        rowsArray.forEach(row => { row.style.opacity = '0'; row.style.transition = 'opacity 0.3s ease'; });
        setTimeout(() => {
            if (dynamicArea && APP.originalPlaceholder) { dynamicArea.innerHTML = ''; dynamicArea.appendChild(APP.originalPlaceholder.cloneNode(true)); deviceRowMap.clear(); previousOnlineMap.clear(); }
        }, 300);
    }

    return { init, render, onDeviceOnline, onDeviceOffline, onDeviceConnected, onDeviceDisconnected, onDeviceUpdated, showPlaceholder };
})();