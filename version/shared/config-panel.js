var ConfigPanel = (function() {
    const { ipcRenderer } = require('electron');
    const path = require('path');
    const os = require('os');
    const fs = require('fs');
    let stopBtn = null;
    let stopConfirmTimer = null;
    let firstClickTime = 0;
    let configManagerOverlay = null;

    function animatePanelsForStart() {
        const configPanel = document.querySelector('.config-panel');
        if (configPanel) configPanel.classList.add('hidden');
    }

    function animatePanelsForStop() {
        const configPanel = document.querySelector('.config-panel');
        if (configPanel) configPanel.classList.remove('hidden');
    }

    function init() {
        const authCheck = document.getElementById('authCheck');
        const lockBtn = document.getElementById('lockBtn');
        const launchBtn = document.getElementById('launchBtn');
        stopBtn = document.getElementById('stopBtn');
        const helpBtn = document.getElementById('helpBtn');
        const exportLogBtn = document.getElementById('exportLogBtn');
        const configSettingsBtn = document.getElementById('configSettingsBtn');

        if (authCheck) authCheck.addEventListener('change', async function() {
            if (this.checked) {
                const res = await fetch(APP.API + '/check-web-password');
                const data = await res.json();
                if (!data.exists) {
                    showPasswordModal();
                    this.checked = false;
                }
            }
        });

        if (lockBtn) lockBtn.addEventListener('click', showPasswordModal);

        if (launchBtn) {
            launchBtn.addEventListener('click', function() {
                if (stopBtn && stopBtn.classList.contains('confirm-mode')) {
                    resetStopButton();
                }
                start();
            });
        }
        if (stopBtn) stopBtn.addEventListener('click', function(e) {
            handleStopClick();
        });

        if (helpBtn) helpBtn.addEventListener('click', () => {
            ipcRenderer.send('open-fullscreen', 'http://127.0.0.1:31416/help.html');
        });
        if (exportLogBtn) exportLogBtn.addEventListener('click', async () => {
            try {
                const result = await fetch(APP.API + '/export-log').then(r => r.json());
                if (result.success) {
                    const savePath = await ipcRenderer.invoke('show-save-dialog', {
                        title: '保存日志',
                        defaultPath: path.join(os.homedir(), 'Desktop', 'oscscript_log_' + Date.now() + '.osc-log')
                    });
                    if (savePath) {
                        fs.writeFileSync(savePath, result.data, 'utf8');
                        alert('日志已保存到: ' + savePath);
                    }
                } else {
                    alert('保存日志失败: ' + (result.error || '未知错误'));
                }
            } catch (e) {
                alert('保存日志出错: ' + e.message);
            }
        });
        if (configSettingsBtn) configSettingsBtn.addEventListener('click', showConfigManager);
    }
    
    async function showConfigManager() {
        if (configManagerOverlay) return;
        
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        const box = document.createElement('div');
        box.className = 'modal-box';
        box.style.width = '400px';
        box.innerHTML = '<h3>配置管理</h3><div id="configListContainer" style="max-height: 300px; overflow-y: auto; margin-bottom: 14px;"></div><div class="modal-actions" style="justify-content: flex-end;"><button class="modal-btn cancel" id="configManagerClose">关闭</button></div>';
        overlay.appendChild(box);
        document.body.appendChild(overlay);
        configManagerOverlay = overlay;
        
        const close = () => { configManagerOverlay?.remove(); configManagerOverlay = null; };
        document.getElementById('configManagerClose').addEventListener('click', close);
        overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
        
        await loadConfigList();
    }
    
    async function loadConfigList() {
        const container = document.getElementById('configListContainer');
        if (!container) return;
        
        try {
            const res = await fetch(APP.API + '/list');
            const configs = await res.json();
            
            if (!configs || configs.length === 0) {
                container.innerHTML = '<div style="text-align: center; color: var(--text-muted, #8a97ae); padding: 20px;">无配置</div>';
                return;
            }
            
            container.innerHTML = configs.map(config => {
                const canDelete = (config.edition === 'free' || config.needsActivation);
                const cleanTitle = config.title.replace(/【.*?】/g, '');
                
                let badgeClass = 'free';
                let badgeText = 'Free';
                let bgColor = 'rgba(234,179,8,0.2)';
                let textColor = '#eab308';
                
                if (config.edition === 'complete') {
                    if (config.needsActivation) {
                        badgeClass = 'inactive';
                        badgeText = '未激活';
                        bgColor = 'rgba(245,95,95,0.2)';
                        textColor = '#f55f5f';
                    } else {
                        badgeClass = 'pro';
                        badgeText = 'Pro';
                        bgColor = 'rgba(95,220,124,0.2)';
                        textColor = '#5fdc7c';
                    }
                }
                
                let deleteBtn = '';
                if (canDelete) {
                    deleteBtn = '<button class="delete-config-btn" data-id="' + config.id + '" data-title="' + cleanTitle + '" style="background:transparent;border:none;color:#8a97ae;font-size:16px;cursor:pointer;padding:4px;border-radius:8px;transition:0.15s;">×</button>';
                }
                
                return '<div style="display:flex;align-items:center;justify-content:space-between;padding:10px 0;border-bottom:1px solid rgba(255,255,255,0.1);">' +
                    '<div style="display:flex;align-items:center;gap:8px;">' +
                    '<span style="font-size:10px;padding:3px 8px;border-radius:12px;font-weight:500;background:' + bgColor + ';color:' + textColor + '">' + badgeText + '</span>' +
                    '<span style="color:#f0f4fc;">' + cleanTitle + '</span>' +
                    '</div>' + deleteBtn + '</div>';
            }).join('');
            
            const deleteBtns = container.querySelectorAll('.delete-config-btn');
            deleteBtns.forEach(btn => {
                btn.addEventListener('click', async function(e) {
                    e.stopPropagation();
                    const id = this.dataset.id;
                    const title = this.dataset.title;
                    if (confirm('删除后无法恢复，继续删除"' + title + '"吗？')) {
                        await deleteConfig(id);
                    }
                });
                btn.addEventListener('mouseenter', function() {
                    this.style.color = '#f55f5f';
                    this.style.background = 'rgba(245,95,95,0.15)';
                });
                btn.addEventListener('mouseleave', function() {
                    this.style.color = '#8a97ae';
                    this.style.background = 'transparent';
                });
            });
        } catch (e) {
            console.error('加载配置失败:', e);
            container.innerHTML = '<div style="text-align: center; color: #f55f5f; padding: 20px;">加载失败</div>';
        }
    }
    
    async function deleteConfig(id) {
        try {
            const res = await fetch(APP.API + '/delete-config', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: id })
            });
            const data = await res.json();
            if (data && data.success) {
                alert('删除成功');
                await loadConfigList();
                await APP.loadConfigs();
            } else {
                alert('删除失败: ' + (data.error || '未知错误'));
            }
        } catch (e) {
            alert('删除出错: ' + e.message);
        }
    }

    function resetStopButton() {
        if (stopConfirmTimer) {
            clearTimeout(stopConfirmTimer);
            stopConfirmTimer = null;
        }
        if (stopBtn) {
            stopBtn.classList.remove('confirm-mode');
            stopBtn.style.transition = '';
            stopBtn.innerHTML = '<span>■</span>';
            stopBtn.style.width = '53px';
        }
        firstClickTime = 0;
    }

    async function handleStopClick() {
        const now = Date.now();
        const doubleClickThreshold = 300;
        const confirmTimeout = 2000;

        if (stopBtn.classList.contains('confirm-mode')) {
            await stop();
            return;
        }

        if (now - firstClickTime < doubleClickThreshold) {
            await stop();
            return;
        }

        firstClickTime = now;
        stopBtn.classList.add('confirm-mode');
        stopBtn.innerHTML = '<span>确认停止</span>';
        stopBtn.style.width = '120px';

        if (stopConfirmTimer) {
            clearTimeout(stopConfirmTimer);
        }
        stopConfirmTimer = setTimeout(() => {
            resetStopButton();
        }, confirmTimeout);
    }

    async function start() {
        if (APP.isRunning) return;
        
        const launchBtn = document.getElementById('launchBtn');
        if (launchBtn) {
            launchBtn.classList.add('running');
            const runningBtnSpan = launchBtn.querySelector('span');
            if (runningBtnSpan) runningBtnSpan.textContent = '⚡ 运行中…';
        }
        if (stopBtn) {
            stopBtn.classList.add('visible');
        }
        animatePanelsForStart();
        
        const configSelect = document.getElementById('configSelect');
        const cfg = configSelect ? configSelect.value : null;
        if (!cfg) {
            if (launchBtn) {
                launchBtn.classList.remove('running');
                const runningBtnSpan = launchBtn.querySelector('span');
                if (runningBtnSpan) runningBtnSpan.textContent = '▶ 启动 OSC 服务';
            }
            if (stopBtn) stopBtn.classList.remove('visible');
            animatePanelsForStop();
            return alert('请选择配置');
        }
        const dualSection = document.getElementById('dualSection');
        const dual = APP.currentFeatureLevel === 'pro' && dualSection && dualSection.classList.contains('visible');
        const cfg2 = dual ? document.getElementById('secondConfigSelect')?.value : null;
        const useAuth = document.getElementById('authCheck')?.checked || false;
        if (useAuth) {
            const pw = await fetch(APP.API + '/check-web-password').then(r => r.json());
            if (!pw.exists) { 
                alert('请先设置 Web 密码'); 
                document.getElementById('authCheck').checked = false; 
                if (launchBtn) {
                    launchBtn.classList.remove('running');
                    const runningBtnSpan = launchBtn.querySelector('span');
                    if (runningBtnSpan) runningBtnSpan.textContent = '▶ 启动 OSC 服务';
                }
                if (stopBtn) stopBtn.classList.remove('visible');
                animatePanelsForStop();
                return; 
            }
        }
        const params = new URLSearchParams({ mode: dual ? 'dual' : 'single', config1: cfg, auth: useAuth });
        if (dual) params.append('config2', cfg2);
        
        animatePanelsForStart();
        
        const res = await fetch(APP.API + '/start?' + params.toString());
        if (res.status === 403) {
            const err = await res.json();
            if (err.error && err.error.includes('needs_activation')) {
                window.showActivationModal(err.encId, err.title);
            } else if (err.error && err.error.includes('machine_mismatch')) {
                if (confirm('机器未授权：' + err.title + '，请联系作者。\n\n是否生成授权信息文件？')) {
                    const a = await fetch(APP.API + '/generate-auth');
                    const data = await a.json();
                    alert('授权信息文件已生成到桌面：' + data.file + '\n请发送给作者。');
                }
            } else if (err.error) {
                // dual_requires_pro 静默处理
                if (!err.error.includes('dual_requires_pro')) {
                    if (confirm(err.error)) {
                        const a = await fetch(APP.API + '/generate-auth');
                        const data = await a.json();
                        alert('授权信息文件已生成到桌面：' + data.file + '\n请发送给作者。');
                    }
                }
            }
            APP.setLed('red', '错误');
            if (launchBtn) {
                launchBtn.classList.remove('running');
                const runningBtnSpan = launchBtn.querySelector('span');
                if (runningBtnSpan) runningBtnSpan.textContent = '▶ 启动 OSC 服务';
            }
            if (stopBtn) stopBtn.classList.remove('visible');
            animatePanelsForStop();
            return;
        }
        if (res.ok) {
            const data = await res.json();
            APP.currentMode = data.dual ? 'dual' : 'single';
            localStorage.setItem('osc_last_success_data', JSON.stringify(data));
            APP.isRunning = true;
            animatePanelsForStart();
            HeaderCard.updateLogoByState();
            setTimeout(() => {
                SuccessContainer.show(data);
            }, 1000);
        } else alert('启动失败');
    }

    async function stop() {
        const launchBtn = document.getElementById('launchBtn');
        if (stopBtn) {
            stopBtn.classList.remove('confirm-mode');
            stopBtn.style.opacity = '0';
            stopBtn.style.transition = 'opacity 0.5s ease';
        }
        if (launchBtn) {
            launchBtn.classList.remove('running');
            const runningBtnSpan = launchBtn.querySelector('span');
            if (runningBtnSpan) runningBtnSpan.textContent = '▶ 启动 OSC 服务';
        }
        
        await fetch(APP.API + '/stop');
        SuccessContainer.hide();
        localStorage.removeItem('osc_last_success_data');
        APP.isRunning = false;
        DeviceList.showPlaceholder();
        animatePanelsForStop();
        APP.deviceListRendered = false;
        document.getElementById('deviceCountDisplay') && (document.getElementById('deviceCountDisplay').textContent = '未连接');
        document.getElementById('primaryDisplay') && (document.getElementById('primaryDisplay').innerHTML = '');
        HeaderCard.updateLogoByState();
        APP.setLed('yellow', '就绪');
        
        setTimeout(() => {
            if (stopBtn) {
                stopBtn.classList.remove('visible');
                stopBtn.style.transition = '';
                stopBtn.style.opacity = '';
                stopBtn.innerHTML = '<span>■</span>';
                stopBtn.style.width = '53px';
            }
        }, 500);
    }

    function showPasswordModal() {
        const overlay = document.createElement('div'); overlay.className = 'modal-overlay';
        const box = document.createElement('div'); box.className = 'modal-box';
        // 弹窗中的 Logo
        box.innerHTML = '<img src="/img/SOS.png" alt="logo" style="width: 48px; height: 48px; border-radius: 50%; display: block; margin: 0 auto 14px;">' +
            '<h3>设置 Web 访问密码</h3><input type="text" id="modalUsername" placeholder="用户名" autocomplete="off"><input type="password" id="modalPassword" placeholder="密码"><div class="modal-actions"><button class="modal-btn delete" id="modalDeleteBtn">删除密码</button><div style="display:flex;gap:10px;"><button class="modal-btn cancel" id="modalCancelBtn">取消</button><button class="modal-btn" id="modalSaveBtn">保存</button></div></div>';
        overlay.appendChild(box); document.body.appendChild(overlay);
        const close = () => overlay.remove();
        document.getElementById('modalSaveBtn').addEventListener('click', async () => {
            const u = document.getElementById('modalUsername').value.trim();
            const p = document.getElementById('modalPassword').value;
            if (u && p) {
                await fetch(APP.API + '/set-web-password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) });
                alert('密码已设置');
                close();
            } else alert('用户名和密码不能为空');
        });
        document.getElementById('modalCancelBtn').addEventListener('click', close);
        document.getElementById('modalDeleteBtn').addEventListener('click', async () => { await fetch(APP.API + '/delete-web-password', { method: 'POST' }); close(); });
        overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
    }

    return { init };
})();