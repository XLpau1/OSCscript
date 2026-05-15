var HeaderCard = (function() {
    let logoImg, glowRed, glowGreen, glowPro, glowTransition, glowTransitionPro, logoClickArea;
    let isGreen = false, transitionTimer = null;
    
    // F004: 错误边界 - 安全调用函数
    function safeCall(fn, fallback) {
        return function(...args) {
            try {
                return fn.apply(this, args);
            } catch(e) {
                console.error('[HeaderCard 错误]', e.message);
                if (typeof fallback === 'function') {
                    return fallback.apply(this, args);
                }
                return null;
            }
        };
    }
    
    // 心电图相关变量
    let ecgCanvas, ecgCtx;
    let ecgVisible = false;
    let lastBeatTime = 0;
    let beatTimeout = null;
    let animationFrame = null;
    let ecgEnabled = true; // 心电图是否启用（持久化存储）
    
    // ECG 波形参数
    const QRS_DURATION = 0.8;
    const BEAT_INTERVAL = 1.5;
    const AMPLITUDE_SCALE = 1.0;
    const SAMPLE_RATE = 10;  // F005: 心跳波形采样率，降低减少CPU占用
    const GRID_SPEED = 2.0;  // F005: 网格移动速度系数，补偿采样率降低
    const DOT_X_RATIO = 0.80;
    const GRID_SIZE = 20;
    
    // 缓冲区
    const BUF_SIZE = 1000;
    const buffer = new Array(BUF_SIZE).fill(0);
    let writePos = 0;
    let gridOffset = 0;
    let lastDrawTime = 0;
    
    // F005: 页面可见性变化时暂停/恢复动画
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            ecgEnabled = false;
        } else {
            ecgEnabled = (APP && APP.ecgEnabled !== undefined) ? APP.ecgEnabled : true;
        }
    });
    
    // 心跳状态
    let beatStartTime = 0;
    let isBeating = false;
    // 随机参数（每次心跳刷新）
    let qrsRandom = {
        sr: 1.0, sq: 1.0, ss: 1.0,
        wide: false, tallT: false
    };

    function init() {
        logoImg = document.getElementById('logoImg');
        glowRed = document.getElementById('glowRed');
        glowGreen = document.getElementById('glowGreen');
        glowPro = document.getElementById('glowPro');
        glowTransition = document.getElementById('glowTransition');
        glowTransitionPro = document.getElementById('glowTransitionPro');
        logoClickArea = document.getElementById('logoClickArea');
        
        // 初始化心电图
        initECG();

        if (logoClickArea) {
            logoClickArea.addEventListener('click', function(e) {
                if (e.altKey && APP.currentFeatureLevel === 'pro' && !APP.isRunning) {
                    const dualSection = document.getElementById('dualSection');
                    if (dualSection) dualSection.classList.toggle('visible');
                }
            });
        }
        
        // 为卡2区域添加点击事件，控制心电图显示
        const card2 = document.querySelector('.card.card-left');
        if (card2) {
            card2.style.position = 'relative';
            card2.style.pointerEvents = 'auto';
            card2.style.webkitAppRegion = 'no-drag'; // 禁用拖拽，允许点击
            card2.addEventListener('click', toggleECG);
        }
    }
    
    // 初始化心电图
    function initECG() {
        ecgCanvas = document.getElementById('ecgCanvas');
        if (!ecgCanvas) return;
        
        ecgCtx = ecgCanvas.getContext('2d');
        
        // 从 localStorage 读取 ECG 启用状态（优先级高于 APP 默认值）
        if (typeof localStorage !== 'undefined') {
            const stored = localStorage.getItem('ecgEnabled');
            if (stored !== null) {
                ecgEnabled = stored === 'true';
            } else if (APP && APP.ecgEnabled !== undefined) {
                ecgEnabled = APP.ecgEnabled;
            }
        } else if (APP && APP.ecgEnabled !== undefined) {
            ecgEnabled = APP.ecgEnabled;
        }
        
        // 监听OSC服务状态变化
        document.addEventListener('app-status-changed', function(e) {
            // free版不显示心电图
            if (APP.currentFeatureLevel === 'free') return;
            
            if (e.detail.isRunning && ecgEnabled) {
                // OSC服务启动且心电图启用，显示心电图
                showECG();
            } else if (!e.detail.isRunning) {
                // OSC服务停止，关闭心电图
                closeECG();
            }
        });
        
        // 添加定时器定期检查服务状态（作为备用机制）
        setInterval(function() {
            // free版不显示心电图
            if (APP.currentFeatureLevel === 'free') return;
            
            if (APP && typeof APP.isRunning !== 'undefined') {
                if (APP.isRunning && !ecgVisible && ecgEnabled) {
                    // 服务运行但心电图不可见，且心电图启用，显示心电图
                    showECG();
                } else if (!APP.isRunning && ecgVisible) {
                    // 服务停止但心电图可见，关闭心电图
                    closeECG();
                }
            }
        }, 500); // 每500毫秒检查一次
        
        // 监听设备连接事件
        document.addEventListener('device_connected', function(e) {
            console.log('ECG: device_connected event received', e.detail);
            if (!APP.isRunning) return;
            
            const uniqueID = e.detail.uniqueID;
            const device = APP.devices.find(d => d.uniqueID === uniqueID);
            if (device && device.uniqueID === APP.mainDeviceId) {
                // 主设备握手成功，触发心跳
                console.log('ECG: Triggering beat for main device connection');
                triggerBeat();
            }
        });
        
        // 监听设备心跳事件
        document.addEventListener('device_heartbeat', function(e) {
            console.log('ECG: device_heartbeat event received', e.detail);
            if (!APP.isRunning) return;
            
            const uniqueID = e.detail.uniqueID;
            const device = APP.devices.find(d => d.uniqueID === uniqueID);
            if (device && device.uniqueID === APP.mainDeviceId) {
                // 主设备收到心跳回复，触发心跳
                console.log('ECG: Triggering beat for main device heartbeat');
                triggerBeat();
            }
        });
    }
    
    // 随机化心电图参数
    function randomizeParams() {
        qrsRandom = {
            sr: 0.7 + Math.random() * 0.5,    // R 波幅度 0.7~1.2（增大随机范围）
            sq: 0.6 + Math.random() * 0.5,    // Q 波幅度 0.6~1.1（增大随机范围）
            ss: 0.6 + Math.random() * 0.5,    // S 波幅度 0.6~1.1（增大随机范围）
            wide: Math.random() < 0.3,         // 30% 概率宽 QRS（增加概率）
            tallT: Math.random() < 0.25,       // 25% 概率高 T 波（增加概率）
            tAmplitude: 0.2 + Math.random() * 0.3, // T 波幅度随机 0.2~0.5
            qSlope: 0.7 + Math.random() * 0.6, // Q 波斜率随机 0.7~1.3
            rSlope: 0.8 + Math.random() * 0.6, // R 波斜率随机 0.8~1.4
            sSlope: 0.8 + Math.random() * 0.6, // S 波斜率随机 0.8~1.4
            duration: 0.6 + Math.random() * 0.5, // 心跳持续时间 0.6~1.1秒（增大范围）
            offset: (Math.random() - 0.5) * 0.08, // 基线偏移 -0.04~0.04（稍增大）
            qDelay: Math.random() * 0.03,      // Q 波起始延迟 0~0.03秒
            rDuration: 0.05 + Math.random() * 0.03, // R 波持续时间随机
            sDuration: 0.03 + Math.random() * 0.03, // S 波持续时间随机
            tDelay: Math.random() * 0.05       // T 波起始延迟 0~0.05秒
        };
    }

    // 生成QRS波群
    function qrsWave(phase) {
        const p = phase;
        const { sr, sq, ss, wide, tallT, tAmplitude, qSlope, rSlope, sSlope, offset, qDelay, rDuration, sDuration, tDelay } = qrsRandom;
        
        // 添加小幅度基线偏移
        const baseline = offset;
        
        // 计算各阶段的时间点，引入随机变化
        const qStart = 0.04 + qDelay;
        const qEnd = qStart + (wide ? 0.08 : 0.06) * (0.9 + Math.random() * 0.2);
        const rEnd = qEnd + rDuration;
        const sEnd = rEnd + sDuration;
        const baseEnd = sEnd + 0.06 * (0.9 + Math.random() * 0.2);
        const tStart = tallT ? (baseEnd + tDelay) : baseEnd;
        const tEnd = tallT ? (tStart + 0.08 * (0.9 + Math.random() * 0.2)) : baseEnd;
        
        if (p < qStart) return baseline;
        
        // Q 波下降（使用随机斜率）
        if (p < qEnd) {
            const t = (p - qStart) / (qEnd - qStart);
            return baseline - t * (0.8 * sq * qSlope);
        }
        
        // R 波上升（使用随机斜率）
        if (p < rEnd) {
            const t = (p - qEnd) / (rEnd - qEnd);
            const qValue = baseline - (0.8 * sq * qSlope);
            return qValue + t * (1.8 * sr * rSlope);
        }
        
        // S 波下降（使用随机斜率）
        if (p < sEnd) {
            const t = (p - rEnd) / (sEnd - rEnd);
            const rValue = baseline + (1.0 * sr * rSlope) - (0.8 * sq * qSlope);
            return rValue - t * (1.6 * ss * sSlope);
        }
        
        // 恢复基线
        if (p < baseEnd) {
            const t = (p - sEnd) / (baseEnd - sEnd);
            const sValue = baseline + (1.0 * sr * rSlope) - (0.8 * sq * qSlope) - (1.6 * ss * sSlope);
            return sValue + t * Math.abs(sValue) * (tallT ? 1.2 : 1.0);
        }
        
        // T 波（使用随机幅度）
        if (tallT && p < tEnd) {
            const t = (p - tStart) / (tEnd - tStart);
            return baseline + Math.sin(t * Math.PI) * tAmplitude;
        }
        
        return baseline;
    }
    
    // 获取信号值
    function getSignalValue(now) {
        if (!isBeating) return 0;
        const elapsed = now - beatStartTime;
        const { duration } = qrsRandom;
        
        // 计算波形相位
        const phase = elapsed / duration;
        
        // 如果超过波形持续时间，停止跳动
        if (phase >= 1.0) {
            isBeating = false;
            return 0;
        }
        
        // 生成波形值
        return qrsWave(phase) * AMPLITUDE_SCALE;
    }
    
    // 绘制心电图
    function drawECG(timestamp) {
        if (!ecgCanvas || !ecgCtx) return;
        
        const w = ecgCanvas.width = ecgCanvas.clientWidth;
        const h = ecgCanvas.height = ecgCanvas.clientHeight;
        if (w === 0 || h === 0) {
            animationFrame = requestAnimationFrame(drawECG);
            return;
        }
        
        const now = timestamp / 1000;
        const dt = Math.min(0.1, now - (lastDrawTime || now));
        lastDrawTime = now;
        
        const value = getSignalValue(now);
        const samples = Math.max(1, Math.round(dt * SAMPLE_RATE));
        for (let i = 0; i < samples; i++) {
            buffer[writePos] = value;
            writePos = (writePos + 1) % BUF_SIZE;
        }
        
        gridOffset = (gridOffset + dt * SAMPLE_RATE * GRID_SPEED) % GRID_SIZE;
        const midY = h / 2;
        const dotX = Math.floor(w * DOT_X_RATIO);
        
        // 绘制网格
        ecgCtx.clearRect(0, 0, w, h);
        ecgCtx.strokeStyle = 'rgba(0,180,0,0.3)';
        ecgCtx.lineWidth = 0.5;
        for (let y = 0; y < h; y += GRID_SIZE) {
            ecgCtx.beginPath(); ecgCtx.moveTo(0, y); ecgCtx.lineTo(w, y); ecgCtx.stroke();
        }
        for (let x = -gridOffset; x < w; x += GRID_SIZE) {
            ecgCtx.beginPath(); ecgCtx.moveTo(x, 0); ecgCtx.lineTo(x, h); ecgCtx.stroke();
        }
        
        // 左侧渐隐波形
        const halfW = w * 0.5;
        const grad = ecgCtx.createLinearGradient(0, 0, dotX, 0);
        grad.addColorStop(0, 'rgba(0,255,0,0)');
        grad.addColorStop(halfW / dotX, 'rgba(0,255,0,0.7)');
        grad.addColorStop(1, 'rgba(0,255,0,0.7)');
        ecgCtx.beginPath();
        ecgCtx.strokeStyle = grad;
        ecgCtx.lineWidth = 1.8;
        let first = true;
        for (let x = 0; x < dotX; x++) {
            const idx = (writePos - dotX + x + BUF_SIZE) % BUF_SIZE;
            const y = midY - buffer[idx] * (h / 2 - 8);
            if (first) { ecgCtx.moveTo(x, y); first = false; } else ecgCtx.lineTo(x, y);
        }
        ecgCtx.stroke();
        
        // 右侧暗线
        ecgCtx.beginPath();
        ecgCtx.strokeStyle = 'rgba(0,100,0,0.35)';
        ecgCtx.lineWidth = 1;
        ecgCtx.moveTo(dotX, midY);
        ecgCtx.lineTo(w, midY);
        ecgCtx.stroke();
        
        // 光点
        const cur = buffer[(writePos - 1 + BUF_SIZE) % BUF_SIZE];
        const dotY = midY - cur * (h / 2 - 8);
        const intensity = Math.abs(cur);
        const radius = 2 + intensity * 3;
        ecgCtx.save(); ecgCtx.globalAlpha = 0.5 + intensity * 0.3; ecgCtx.shadowColor = '#0f0'; ecgCtx.shadowBlur = 8 + intensity * 8;
        ecgCtx.beginPath(); ecgCtx.arc(dotX, dotY, radius + 1, 0, 2 * Math.PI); ecgCtx.fillStyle = '#0f0'; ecgCtx.fill(); ecgCtx.restore();
        ecgCtx.save(); ecgCtx.globalAlpha = 0.5 + intensity * 0.3; ecgCtx.shadowColor = '#0f0'; ecgCtx.shadowBlur = 12 + intensity * 10;
        ecgCtx.beginPath(); ecgCtx.arc(dotX, dotY, radius, 0, 2 * Math.PI); ecgCtx.fillStyle = '#cfc'; ecgCtx.fill(); ecgCtx.restore();
        ecgCtx.beginPath(); ecgCtx.arc(dotX, dotY, 1, 0, 2 * Math.PI); ecgCtx.fillStyle = '#fff'; ecgCtx.fill();
        
        animationFrame = requestAnimationFrame(drawECG);
    }
    
    // 触发心跳
    function triggerBeat() {
        if (!ecgCanvas || !ecgVisible) return;
        
        // 随机化参数
        randomizeParams();
        
        // 触发心跳
        beatStartTime = performance.now() / 1000;
        isBeating = true;
        lastBeatTime = Date.now();
        
        // 重置超时计时器
        resetBeatTimeout();
    }
    
    // 重置心跳超时计时器
    function resetBeatTimeout() {
        if (beatTimeout) {
            clearTimeout(beatTimeout);
            beatTimeout = null;
        }
        
        // 5秒无跳动则渐隐
        beatTimeout = setTimeout(() => {
            fadeOutECG();
        }, 5000);
    }
    
    // 显示心电图
    function showECG() {
        if (!ecgCanvas) return;
        
        // 先将透明度设为0，然后触发渐显效果
        ecgCanvas.style.opacity = '0';
        ecgVisible = true;
        ecgCanvas.style.pointerEvents = 'none';
        
        // 强制重排以触发过渡
        void ecgCanvas.offsetWidth;
        
        // 设置目标透明度
        ecgCanvas.style.opacity = '0.4';
        
        // 启动绘制
        if (!animationFrame) {
            animationFrame = requestAnimationFrame(drawECG);
        }
    }
    
    // 渐隐心电图
    function fadeOutECG() {
        if (!ecgCanvas || !ecgVisible) return;
        
        ecgCanvas.style.opacity = '0';
        
        // 延迟后隐藏
        setTimeout(() => {
            if (ecgCanvas) {
                ecgVisible = false;
            }
        }, 1000);
    }
    
    // 隐藏心电图
    function hideECG() {
        if (!ecgCanvas) return;
        
        ecgCanvas.style.opacity = '0';
        ecgVisible = false;
    }
    
    // 关闭心电图
    function closeECG() {
        if (!ecgCanvas) return;
        
        // 停止绘制
        if (animationFrame) {
            cancelAnimationFrame(animationFrame);
            animationFrame = null;
        }
        
        // 清除超时
        if (beatTimeout) {
            clearTimeout(beatTimeout);
            beatTimeout = null;
        }
        
        // 渐隐效果
        ecgCanvas.style.opacity = '0';
        
        // 延迟后隐藏
        setTimeout(() => {
            if (ecgCanvas) {
                ecgVisible = false;
            }
        }, 1000);
    }
    
    // 切换心电图显示
    async function toggleECG() {
        if (!ecgCanvas) return;
        ecgEnabled = !ecgEnabled;
        if (typeof localStorage !== 'undefined') localStorage.setItem('ecgEnabled', ecgEnabled);
        if (ecgEnabled && APP && APP.isRunning) {
            showECG();
        } else {
            closeECG();
        }
        if (APP && APP.saveECGSettings) {
            APP.saveECGSettings(ecgEnabled);
        }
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
        transitionTimer = setTimeout(() => {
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

        const isPro = APP.currentFeatureLevel === 'pro';

        // 清除所有光晕激活状态
        if (glowGreen) { glowGreen.classList.remove('active'); glowGreen.classList.add('shrink'); }
        if (glowPro) { glowPro.classList.remove('active'); glowPro.classList.add('shrink'); }

        if (isPro) {
            // Pro 版使用金色过渡光晕
            if (glowTransition) glowTransition.classList.remove('expand'); // 确保绿色过渡关闭
            if (glowTransitionPro) {
                glowTransitionPro.classList.remove('expand');
                void glowTransitionPro.offsetWidth;
                glowTransitionPro.classList.add('expand');
            }
        } else {
            // Free/Basic 使用绿色过渡光晕
            if (glowTransitionPro) glowTransitionPro.classList.remove('expand'); // 确保金色过渡关闭
            if (glowTransition) {
                glowTransition.classList.remove('expand');
                void glowTransition.offsetWidth;
                glowTransition.classList.add('expand');
            }
        }

        transitionTimer = setTimeout(() => {
            if (!isGreen) return;
            if (isPro && glowPro) {
                glowPro.style.display = 'block';
                glowPro.classList.remove('shrink');
                glowPro.classList.add('active');
            } else if (glowGreen) {
                glowGreen.classList.remove('shrink');
                glowGreen.classList.add('active');
            }
            if (glowTransition) glowTransition.classList.remove('expand');
            if (glowTransitionPro) glowTransitionPro.classList.remove('expand');
            transitionTimer = null;
        }, 600);
    }

    function updateLogoByState() {
        if (!APP.isRunning) { setLogoRed(); return; }
        if (APP.currentFeatureLevel === 'pro') {
            const mainDev = APP.mainDeviceId ? APP.devices.find(d => d.uniqueID === APP.mainDeviceId) : null;
            mainDev && mainDev.connected ? setLogoGreen() : setLogoRed();
        } else if (APP.currentFeatureLevel === 'free') {
            APP.devices.some(d => d.online) ? setLogoGreen() : setLogoRed();
        } else {
            APP.devices.some(d => d.connected) ? setLogoGreen() : setLogoRed();
        }
    }

    function updateLEDByState() {
        if (!APP.isRunning) { APP.setLed('yellow', '就绪'); return; }
        if (APP.currentFeatureLevel === 'free') {
            APP.devices.some(d => d.online) ? APP.setLed('green', '运行中') : APP.setLed('yellow', '等待设备');
            return;
        }
        const mainDev = APP.mainDeviceId ? APP.devices.find(d => d.uniqueID === APP.mainDeviceId) : null;
        if (mainDev && mainDev.connected) APP.setLed('green', '运行中');
        else if (APP.devices.length > 0) APP.setLed('yellow', '等待连接');
        else APP.setLed('yellow', '等待连接');
    }

    // 快速翻转切换动画（第二种特效） - 文字翻转动画效果
    function animateTextChange(element, newText, skipAnimation) {
        if (!element) return;
        
        const isPro = APP.currentFeatureLevel === 'pro';
        const currentText = element.textContent;
        
        if (isPro) {
            element.classList.add('pro-gold-flow');
        }
        
        if (currentText === newText) return;
        
        if (skipAnimation || !currentText) {
            element.textContent = newText;
            return;
        }
        
        // 确保元素有翻牌动画类
        element.classList.add('flip-text');
        
        // 添加翻转动画类
        element.classList.add('flipping');
        
        // 动画完成后更新文本并移除动画类
        setTimeout(() => {
            element.textContent = newText;
            element.classList.remove('flipping');
        }, 350); // 匹配CSS中的0.35s翻牌动画时间
    }
    
    // 徽章垂直进出动画 - 出场：上划走，入场：从下往上划入
    function animateBadgeChange(container, newHtml) {
        if (!container) return;
        
        const currentHtml = container.innerHTML;
        if (currentHtml === newHtml) return;
        
        // 获取当前徽章元素
        const currentBadge = container.querySelector('.badge');
        
        if (currentBadge) {
            // 移除所有可能的动画类
            currentBadge.classList.remove('slide-in', 'slide-out');
            
            // 添加出场动画
            currentBadge.classList.add('slide-out');
            
            // 等待出场动画完成
            setTimeout(() => {
                // 更新内容
                container.innerHTML = newHtml;
                
                // 为新徽章添加入场动画
                const newBadge = container.querySelector('.badge');
                if (newBadge) {
                    // 移除所有可能的动画类
                    newBadge.classList.remove('slide-in', 'slide-out');
                    
                    // 添加入场动画
                    newBadge.classList.add('slide-in');
                    
                    // 动画完成后移除动画类，防止重复触发
                    setTimeout(() => {
                        if (newBadge && newBadge.parentNode === container) {
                            newBadge.classList.remove('slide-in');
                        }
                    }, 80);
                }
            }, 80);
        } else {
            // 没有当前徽章，直接添加新徽章并播放入场动画
            container.innerHTML = newHtml;
            const newBadge = container.querySelector('.badge');
            if (newBadge) {
                // 移除所有可能的动画类
                newBadge.classList.remove('slide-in', 'slide-out');
                
                // 添加入场动画
                newBadge.classList.add('slide-in');
                
                // 动画完成后移除动画类
                setTimeout(() => {
                    if (newBadge && newBadge.parentNode === container) {
                        newBadge.classList.remove('slide-in');
                    }
                }, 80);
            }
        }
    }

    function updateCard1Status() {
        const deviceCountDisplay = document.getElementById('deviceCountDisplay');
        const primaryDisplay = document.getElementById('primaryDisplay');
        if (!deviceCountDisplay) return;
        
        const isPro = APP.currentFeatureLevel === 'pro';
        
        if (!APP.isRunning) { 
            animateTextChange(deviceCountDisplay, '未连接');
            animateBadgeChange(primaryDisplay, '');
            return; 
        }
        
        if (APP.currentFeatureLevel === 'free' || APP.currentFeatureLevel === 'basic') {
            const conn = APP.devices.find(d => d.connected);
            animateTextChange(deviceCountDisplay, conn ? '已连接' : '未连接');
            animateBadgeChange(primaryDisplay, conn ? '<span class="badge">' + (conn.workspace || '') + '</span>' : '');
            return;
        }
        
        // Pro 版
        const total = APP.devices.filter(d => d.connected).length;
        const newText = total > 0 ? '已连接(' + total + ')' : '未连接';
        animateTextChange(deviceCountDisplay, newText);
        
        const main = APP.mainDeviceId ? APP.devices.find(d => d.uniqueID === APP.mainDeviceId) : null;
        if (main && main.connected) animateBadgeChange(primaryDisplay, '<span class="badge">' + (main.workspace || '') + ' (主控)</span>');
        else if (main) animateBadgeChange(primaryDisplay, '<span class="badge red blink-red">已断开 (主控)</span>');
        else animateBadgeChange(primaryDisplay, '');
    }

    function updateConfigDisplayStatus() {
        const configDisplay = document.getElementById('configDisplay');
        if (!configDisplay) return;

        if (APP.errorMessages.length) {
            animateBadgeChange(configDisplay, '<span class="badge red"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#f55f5f;margin-right:4px;"></span>' + APP.errorMessages[APP.errorIndex].text + '</span>');
            return;
        }
        if (APP.needPassword && APP.currentFeatureLevel !== 'free') {
            animateBadgeChange(configDisplay, '<span class="badge red blink-red"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#f55f5f;margin-right:4px;"></span>⚠️ OSC密码错误</span>');
            return;
        }
        const configSelect = document.getElementById('configSelect');
        const cfg = configSelect?.value ? APP.currentConfigs.find(c => c.id === configSelect.value) : null;

        if (!APP.isRunning) {
            animateBadgeChange(configDisplay, '<span class="badge yellow"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#eab308;margin-right:4px;"></span>请启动OSC服务</span>');
            return;
        }
        if (!configSelect?.value) {
            animateBadgeChange(configDisplay, '<span class="badge yellow"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#eab308;margin-right:4px;"></span>请选择配置文件</span>');
            return;
        }
        if (APP.currentFeatureLevel === 'free' && cfg && cfg.edition === 'complete' && !cfg.decryptFailed) {
            animateBadgeChange(configDisplay, '<span class="badge yellow"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#eab308;margin-right:4px;"></span>请升级系统</span>');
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
            const main = APP.devices.find(d => d.uniqueID === APP.mainDeviceId);
            if (!main || !main.connected) {
                animateBadgeChange(configDisplay, '<span class="badge red"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#f55f5f;margin-right:4px;"></span>请连接主设备</span>');
                return;
            }
            const uc = APP.devices.filter(d => !d.connected && d.online).length;
            if (uc > 0) {
                animateBadgeChange(configDisplay, '<span class="badge yellow"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#eab308;margin-right:4px;"></span>' + uc + ' 个设备可连接</span>');
                return;
            }

            if (APP.trialActive && APP.trialRemainingDays !== undefined) {
                animateBadgeChange(configDisplay, '<span class="badge"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#eab308;margin-right:4px;"></span>试用期剩余 ' + APP.trialRemainingDays + ' 天</span>');
                return;
            }

            animateBadgeChange(configDisplay, '<span class="badge"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#5fdc7c;margin-right:4px;"></span>正常</span>');
            return;
        }
        const connected = APP.devices.some(d => d.connected);

        if (APP.trialActive && APP.trialRemainingDays !== undefined) {
            animateBadgeChange(configDisplay, '<span class="badge"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#eab308;margin-right:4px;"></span>试用期剩余 ' + APP.trialRemainingDays + ' 天</span>');
            return;
        }

        if (connected) {
            animateBadgeChange(configDisplay, '<span class="badge"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#5fdc7c;margin-right:4px;"></span>已连接</span>');
        } else {
            animateBadgeChange(configDisplay, '');
        }
    }

    // 暴露给外部，用于在启动成功时添加流光类（由 success-container 调用）
    function applyProGoldFlowToServiceStatus() {
        const serviceStatus = document.getElementById('serviceStatus');
        if (serviceStatus && APP.currentFeatureLevel === 'pro') {
            serviceStatus.classList.add('pro-gold-flow');
        }
    }

    // 清理函数，防止内存泄漏（F003）
    function destroy() {
        // 停止心电图动画
        if (animationFrame) {
            cancelAnimationFrame(animationFrame);
            animationFrame = null;
        }
        if (beatTimeout) {
            clearTimeout(beatTimeout);
            beatTimeout = null;
        }
        // 停止定时器
        if (transitionTimer) {
            clearTimeout(transitionTimer);
            transitionTimer = null;
        }
        ecgEnabled = false;
        console.log('[HeaderCard] 已清理定时器');
    }

    // 页面卸载时自动清理
    window.addEventListener('beforeunload', destroy);

    return {
        init,
        setLogoRed, setLogoGreen, updateLogoByState,
        updateLEDByState, updateCard1Status, updateConfigDisplayStatus,
        applyProGoldFlowToServiceStatus,
        animateTextChange,
        destroy
    };
})();
