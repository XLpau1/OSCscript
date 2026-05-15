var SuccessContainer = (function() {
    let container = null;
    let copyToast = null;
    let isExpanded = false;
    let savedContent = '';

    function init() {
        container = document.getElementById('successContainer');
        if (!container) return;
    }

    function toggle() {
        if (!container) return;
        if (isExpanded) {
            container.classList.remove('expanded');
            isExpanded = false;
            setTimeout(() => resizeWindow(), 500);
        } else {
            if (savedContent) {
                container.innerHTML = savedContent;
                bindUrlClickEvents();
            }
            container.classList.add('expanded');
            isExpanded = true;
            requestAnimationFrame(() => {
                requestAnimationFrame(autoFitFonts);
            });
            setTimeout(() => resizeWindow(), 500);
        }
    }

    function resizeWindow() {
        try {
            const panel = document.getElementById('mainPanel');
            if (panel && window.ipcRenderer) {
                window.ipcRenderer.send('resize-window', { height: Math.round(panel.scrollHeight) });
            }
        } catch (e) {}
    }

    function bindUrlClickEvents() {
        const urlDivs = container.querySelectorAll('.url-item div[data-url]');
        urlDivs.forEach(div => {
            div.style.cursor = 'pointer';
            div.addEventListener('click', function(e) {
                e.stopPropagation();
                const url = this.getAttribute('data-url');
                if (!url) return;
                navigator.clipboard.writeText(url).then(() => {
                    showCopyToast(e);
                }).catch(() => {});
            });
        });
    }

    function showCopyToast(e) {
        if (!copyToast) {
            copyToast = document.createElement('div');
            copyToast.textContent = '已复制';
            copyToast.style.cssText = `
                position: fixed;
                background: #1d893b;
                color: white;
                padding: 6px 14px;
                border-radius: 8px;
                z-index: 9999;
                pointer-events: none;
                transition: opacity 0.3s;
                font-size: 13px;
                opacity: 0;
            `;
            document.body.appendChild(copyToast);
        }
        copyToast.style.left = e.clientX + 'px';
        copyToast.style.top = (e.clientY - 30) + 'px';
        copyToast.style.transform = 'translate(-50%, -100%)';
        copyToast.style.opacity = '1';

        clearTimeout(copyToast.hideTimer);
        copyToast.hideTimer = setTimeout(() => {
            copyToast.style.opacity = '0';
            copyToast.hideTimer = null;
        }, 800);
    }

    function autoFitFonts() {
        if (!container) return;
        const items = container.querySelectorAll('.url-item div');
        items.forEach(div => {
            const style = getComputedStyle(div);
            let baseSize = parseFloat(style.fontSize);
            if (!baseSize || baseSize < 8) return;
            div.style.fontSize = '';
            if (div.scrollWidth <= div.clientWidth) return;
            let fontSize = baseSize;
            while (div.scrollWidth > div.clientWidth && fontSize > 8) {
                fontSize -= 0.5;
                div.style.fontSize = fontSize + 'px';
            }
        });
    }

    function show(data) {
        if (!container) init();
        if (!container) return;

        const titleText = window.successTitleText || '⭐️ 启动成功';
        const blessText = window.blessText || '🎉 祝您演出顺利！';
        const isPro = APP.currentFeatureLevel === 'pro';
        const goldClass = isPro ? ' pro-gold-flow' : '';

        let h = '<div style="text-align:center;">';
        h += `<div class="success-title${goldClass}">${titleText}</div>`;
        if (data.dual && data.lanUrls && data.lanUrls.length >= 2) {
            const c1 = APP.currentConfigs.find(c => c.id === document.getElementById('configSelect')?.value) || { title: '主配置' };
            const c2 = APP.currentConfigs.find(c => c.id === document.getElementById('secondConfigSelect')?.value) || { title: '副配置' };
            h += `<div class="url-item"><div data-url="${data.lanUrls[0]}">${c1.title}： <span>${data.lanUrls[0]}</span></div><div data-url="${data.lanUrls[1]}">${c2.title}： <span>${data.lanUrls[1]}</span></div></div>`;
        } else {
            const ct = (APP.currentConfigs.find(c => c.id === document.getElementById('configSelect')?.value) || {}).title || '控制界面';
            const url = data.lanUrl || data.url;
            h += `<div class="url-item"><div data-url="${url}">${ct}： <span>${url}</span></div></div>`;
        }
        h += `<div class="bless${goldClass}">${blessText}</div></div>`;

        container.innerHTML = h;
        savedContent = h;
        container.classList.add('expanded');
        isExpanded = true;

        bindUrlClickEvents();

        requestAnimationFrame(() => {
            requestAnimationFrame(autoFitFonts);
        });

        if (isPro && typeof HeaderCard !== 'undefined' && HeaderCard.applyProGoldFlowToServiceStatus) {
            HeaderCard.applyProGoldFlowToServiceStatus();
        }

        setTimeout(() => resizeWindow(), 600);
    }

    function hide() {
        if (!container) container = document.getElementById('successContainer');
        if (!container) return;
        container.classList.remove('expanded');
        isExpanded = false;
        savedContent = '';
        setTimeout(() => {
            if (container && !container.classList.contains('expanded')) {
                container.innerHTML = '';
            }
            resizeWindow();
        }, 1000);
    }

    function restore(data) {
        show(data);
    }

    return { init, show, hide, restore, toggle };
})();