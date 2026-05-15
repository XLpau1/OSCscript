var HeaderCard = (function() {
    var logoImg = null;
    var glowRed = null;
    var glowGreen = null;
    var glowPro = null;
    var glowTransition = null;
    var glowTransitionPro = null;
    var logoClickArea = null;

    var isGreen = false;
    var transitionTimer = null;

    function init() {
        logoImg = document.getElementById('logoImg');
        glowRed = document.getElementById('glowRed');
        glowGreen = document.getElementById('glowGreen');
        glowPro = document.getElementById('glowPro');
        glowTransition = document.getElementById('glowTransition');
        glowTransitionPro = document.getElementById('glowTransitionPro');
        logoClickArea = document.getElementById('logoClickArea');
    }

    function clearLogoTransitionTimer() {
        if (transitionTimer) { clearTimeout(transitionTimer); transitionTimer = null; }
    }

    function setLogoRed() {
        if (!isGreen) return;
        isGreen = false;
        clearLogoTransitionTimer();
        if (logoImg) logoImg.classList.remove('spin');
        if (glowGreen) { glowGreen.classList.remove('active'); glowGreen.classList.add('shrink'); }
        if (glowPro) { glowPro.classList.remove('active'); glowPro.classList.add('shrink'); }
        if (glowRed) glowRed.classList.remove('hide');
        if (glowTransition) glowTransition.classList.remove('expand');
        if (glowTransitionPro) glowTransitionPro.classList.remove('expand');
        transitionTimer = setTimeout(function() {
            if (!isGreen && glowGreen) glowGreen.classList.remove('shrink');
            if (!isGreen && glowPro) glowPro.classList.remove('shrink');
            transitionTimer = null;
        }, 600);
    }

    function setLogoGreen() {
        if (isGreen) return;
        isGreen = true;
        clearLogoTransitionTimer();
        if (logoImg) logoImg.classList.add('spin');
        if (glowRed) glowRed.classList.add('hide');

        if (glowGreen) { glowGreen.classList.remove('active'); glowGreen.classList.add('shrink'); }
        if (glowPro) { glowPro.classList.remove('active'); glowPro.classList.add('shrink'); }
        if (glowTransitionPro) glowTransitionPro.classList.remove('expand');

        if (glowTransition) {
            glowTransition.classList.remove('expand');
            void glowTransition.offsetWidth;
            glowTransition.classList.add('expand');
        }

        transitionTimer = setTimeout(function() {
            if (!isGreen) return;
            if (glowGreen) {
                glowGreen.classList.remove('shrink');
                glowGreen.classList.add('active');
            }
            if (glowTransition) glowTransition.classList.remove('expand');
            transitionTimer = null;
        }, 600);
    }

    function updateLogoByState() {
        if (!APP.isRunning) { setLogoRed(); return; }
        if (APP.currentFeatureLevel === 'pro') {
            var mainDev = APP.mainDeviceId ? APP.devices.find(function(d) { return d.uniqueID === APP.mainDeviceId; }) : null;
            mainDev && mainDev.connected ? setLogoGreen() : setLogoRed();
        } else if (APP.currentFeatureLevel === 'free') {
            APP.devices.some(function(d) { return d.online; }) ? setLogoGreen() : setLogoRed();
        } else {
            APP.devices.some(function(d) { return d.connected; }) ? setLogoGreen() : setLogoRed();
        }
    }

    function updateLEDByState() {
        if (!APP.isRunning) { APP.setLed('yellow', '就绪'); return; }
        if (APP.currentFeatureLevel === 'free') {
            APP.devices.some(function(d) { return d.online; }) ? APP.setLed('green', '运行中') : APP.setLed('yellow', '等待设备');
            return;
        }
        var mainDev = APP.mainDeviceId ? APP.devices.find(function(d) { return d.uniqueID === APP.mainDeviceId; }) : null;
        if (mainDev && mainDev.connected) APP.setLed('green', '运行中');
        else if (APP.devices.length > 0) APP.setLed('yellow', '等待连接');
        else APP.setLed('yellow', '等待连接');
    }

    function animateTextChange(element, newText, skipAnimation) {
        if (!element) return;
        var currentText = element.textContent;
        if (currentText === newText) return;
        if (skipAnimation || !currentText) { element.textContent = newText; return; }
        element.classList.add('flip-text');
        element.classList.add('flipping');
        setTimeout(function() {
            element.textContent = newText;
            element.classList.remove('flipping');
        }, 350);
    }

    function animateBadgeChange(container, newHtml) {
        if (!container) return;
        var currentHtml = container.innerHTML;
        if (currentHtml === newHtml) return;
        var currentBadge = container.querySelector('.badge');
        if (currentBadge) {
            currentBadge.classList.remove('slide-in', 'slide-out');
            currentBadge.classList.add('slide-out');
            setTimeout(function() {
                container.innerHTML = newHtml;
                var newBadge = container.querySelector('.badge');
                if (newBadge) {
                    newBadge.classList.remove('slide-in', 'slide-out');
                    newBadge.classList.add('slide-in');
                    setTimeout(function() {
                        if (newBadge && newBadge.parentNode === container) { newBadge.classList.remove('slide-in'); }
                    }, 80);
                }
            }, 80);
        } else {
            container.innerHTML = newHtml;
            var newBadge = container.querySelector('.badge');
            if (newBadge) {
                newBadge.classList.remove('slide-in', 'slide-out');
                newBadge.classList.add('slide-in');
                setTimeout(function() {
                    if (newBadge && newBadge.parentNode === container) { newBadge.classList.remove('slide-in'); }
                }, 80);
            }
        }
    }

    function updateCard1Status() {
        var deviceCountDisplay = document.getElementById('deviceCountDisplay');
        var primaryDisplay = document.getElementById('primaryDisplay');
        if (!deviceCountDisplay) return;

        if (!APP.isRunning) {
            animateTextChange(deviceCountDisplay, '未连接');
            animateBadgeChange(primaryDisplay, '');
            return;
        }

        if (APP.currentFeatureLevel === 'free') {
            var online = APP.devices.filter(function(d) { return d.online; });
            if (online.length > 0) {
                animateTextChange(deviceCountDisplay, '运行中');
                var first = online[0];
                animateBadgeChange(primaryDisplay, '<span class="badge">' + (first.workspace || first.ip || '设备') + '</span>');
            } else {
                animateTextChange(deviceCountDisplay, '无Qlab设备');
                animateBadgeChange(primaryDisplay, '');
            }
            return;
        }

        if (APP.currentFeatureLevel === 'basic') {
            var conn = APP.devices.find(function(d) { return d.connected; });
            animateTextChange(deviceCountDisplay, conn ? '已连接' : '未连接');
            animateBadgeChange(primaryDisplay, conn ? '<span class="badge">' + (conn.workspace || '') + '</span>' : '');
            return;
        }

        // Pro
        var total = APP.devices.filter(function(d) { return d.connected; }).length;
        var newText = total > 0 ? '已连接(' + total + ')' : '未连接';
        animateTextChange(deviceCountDisplay, newText);

        var main = APP.mainDeviceId ? APP.devices.find(function(d) { return d.uniqueID === APP.mainDeviceId; }) : null;
        if (main && main.connected) animateBadgeChange(primaryDisplay, '<span class="badge">' + (main.workspace || '') + ' (主控)</span>');
        else if (main) animateBadgeChange(primaryDisplay, '<span class="badge red blink-red">已断开 (主控)</span>');
        else animateBadgeChange(primaryDisplay, '');
    }

    function updateConfigDisplayStatus() {
        var configDisplay = document.getElementById('configDisplay');
        if (!configDisplay) return;

        if (APP.errorMessages.length) {
            animateBadgeChange(configDisplay, '<span class="badge red"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#f55f5f;margin-right:4px;"></span>' + APP.errorMessages[APP.errorIndex].text + '</span>');
            return;
        }
        if (APP.needPassword && APP.currentFeatureLevel !== 'free') {
            animateBadgeChange(configDisplay, '<span class="badge red blink-red"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#f55f5f;margin-right:4px;"></span>⚠️ OSC密码错误</span>');
            return;
        }
        var configSelect = document.getElementById('configSelect');
        var cfg = configSelect && configSelect.value ? APP.currentConfigs.find(function(c) { return c.id === configSelect.value; }) : null;

        if (!APP.isRunning) {
            animateBadgeChange(configDisplay, '<span class="badge yellow"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#eab308;margin-right:4px;"></span>请启动OSC服务</span>');
            return;
        }
        if (!configSelect || !configSelect.value) {
            animateBadgeChange(configDisplay, '<span class="badge yellow"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#eab308;margin-right:4px;"></span>请选择配置文件</span>');
            return;
        }
        if (cfg && cfg.decryptFailed) {
            animateBadgeChange(configDisplay, '<span class="badge red"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#f55f5f;margin-right:4px;"></span>配置文件未授权</span>');
            return;
        }
        if (APP.currentFeatureLevel === 'pro' && !APP.mainDeviceId) {
            animateBadgeChange(configDisplay, '<span class="badge red"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#f55f5f;margin-right:4px;"></span>请选择主设备</span>');
            return;
        }
        if (APP.currentFeatureLevel === 'pro') {
            var main = APP.devices.find(function(d) { return d.uniqueID === APP.mainDeviceId; });
            if (!main || !main.connected) {
                animateBadgeChange(configDisplay, '<span class="badge red"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#f55f5f;margin-right:4px;"></span>请连接主设备</span>');
                return;
            }
            var uc = APP.devices.filter(function(d) { return !d.connected && d.online; }).length;
            if (uc > 0) {
                animateBadgeChange(configDisplay, '<span class="badge yellow"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#eab308;margin-right:4px;"></span>' + uc + ' 个设备可连接</span>');
                return;
            }
            animateBadgeChange(configDisplay, '<span class="badge"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#5fdc7c;margin-right:4px;"></span>正常</span>');
            return;
        }
        var connected = APP.devices.some(function(d) { return d.connected; });
        if (connected) {
            animateBadgeChange(configDisplay, '<span class="badge"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#5fdc7c;margin-right:4px;"></span>已连接</span>');
        } else {
            animateBadgeChange(configDisplay, '');
        }
    }

    function applyProGoldFlowToServiceStatus() {
        var serviceStatus = document.getElementById('serviceStatus');
        if (serviceStatus && APP.currentFeatureLevel === 'pro') {
            serviceStatus.classList.add('pro-gold-flow');
        }
    }

    function destroy() {
        if (transitionTimer) { clearTimeout(transitionTimer); transitionTimer = null; }
    }

    return {
        init: init,
        setLogoRed: setLogoRed,
        setLogoGreen: setLogoGreen,
        updateLogoByState: updateLogoByState,
        updateCard1Status: updateCard1Status,
        updateConfigDisplayStatus: updateConfigDisplayStatus,
        updateLEDByState: updateLEDByState,
        applyProGoldFlowToServiceStatus: applyProGoldFlowToServiceStatus,
        destroy: destroy
    };
})();