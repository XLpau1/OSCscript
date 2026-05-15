const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const BASE_DIR = path.resolve(__dirname);

const VERSION_DIRS = { free: 'version/free', basic: 'version/basic', pro: 'version/pro' };

function getFileMap(version) {
  if (!VERSION_DIRS[version]) return {};
  const vd = VERSION_DIRS[version];
  return {
    'index.html':            path.join(BASE_DIR, vd, 'index.html'),
    'core.js':               path.join(BASE_DIR, vd, 'core.js'),
    'device-list.js':        path.join(BASE_DIR, vd, 'device-list.js'),
    'device-manager.js':     path.join(BASE_DIR, vd, 'device-manager.js'),
    'header-card.js':        path.join(BASE_DIR, vd, 'header-card.js'),
    'config-panel.js':       path.join(BASE_DIR, 'version', 'shared', 'config-panel.js'),
    'success-container.js':  path.join(BASE_DIR, 'version', 'shared', 'success-container.js'),
    'header-card.html':      path.join(BASE_DIR, 'version', 'shared', 'templates', 'header-card.html'),
    'device-list.html':      path.join(BASE_DIR, 'version', 'shared', 'templates', 'device-list.html'),
    'config-panel.html':     path.join(BASE_DIR, 'version', 'shared', 'templates', 'config-panel.html'),
    'success-container.html':path.join(BASE_DIR, 'version', 'shared', 'templates', 'success-container.html'),
    'common.css':            path.join(BASE_DIR, 'css', 'common.css'),
    'launcher.js':           path.join(BASE_DIR, 'launcher.js')
  };
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1200,
    height: 950,
    resizable: true,
    webPreferences: { nodeIntegration: true, contextIsolation: false }
  });
  win.loadFile(path.join(__dirname, 'config-editor.html'));
  win.setTitle('OSCscript Config Editor');
}

ipcMain.on('get-version-files', (event, version) => {
  const fm = getFileMap(version);
  const existing = {};
  for (const [k, p] of Object.entries(fm)) {
    existing[k] = fs.existsSync(p);
  }
  event.sender.send('version-files', existing);
});

ipcMain.on('load-version-themes', (event, version) => {
  const indexPath = path.join(BASE_DIR, VERSION_DIRS[version], 'index.html');
  const scPath = path.join(BASE_DIR, 'version', 'shared', 'success-container.js');
  if (!fs.existsSync(indexPath)) {
    event.sender.send('version-themes', {});
    return;
  }
  try {
    const content = fs.readFileSync(indexPath, 'utf8');
    const scContent = fs.existsSync(scPath) ? fs.readFileSync(scPath, 'utf8') : '';
    const values = {};
    if (version === 'pro') {
      for (let i = 0; i < 7; i++) {
        ['PanelBg','CardBg','ConfigBg','CardBorder','TextMuted'].forEach(v => {
          const regex = new RegExp(`const theme${i}${v}\\s*=\\s*'([^']*)';`);
          const match = content.match(regex);
          if (match) values[`theme${i}${v}`] = match[1];
        });
      }
    }
    const vm = content.match(/<div class="version">([^<]*)<\/div>/);
    if (vm) values.versionText = vm[1];
    ['successTitleText','blessText'].forEach(k => {
      const regex = new RegExp(`window\\.${k}\\s*=\\s*'([^']*)'`);
      const match = (scContent || content).match(regex);
      if (match) values[k] = match[1];
    });
    ['copyToastText','defaultConfigTitle'].forEach(k => {
      const regex = new RegExp(`${k === 'copyToastText' ? 'copyToast\\.textContent\\s*=\\s*' : 'title\\\\)\\\\s\\*\\\\|\\\\|\\\\s\\*'}'([^']*)'`);
      const match = (scContent).match(regex);
      if (match) values[k] = match[1];
    });
    event.sender.send('version-themes', values);
  } catch (e) {
    event.sender.send('version-themes', {});
  }
});

ipcMain.on('load-file-content', (event, version, filename) => {
  const fm = getFileMap(version);
  const fp = fm[filename];
  if (!fp || !fs.existsSync(fp)) {
    event.sender.send('file-content', filename, '');
    return;
  }
  try {
    const content = fs.readFileSync(fp, 'utf8');
    event.sender.send('file-content', filename, content);
  } catch (e) {
    event.sender.send('file-content', filename, '');
  }
});

ipcMain.on('save-config', (event, { version, file, params, rawContent }) => {
  const fm = getFileMap(version);
  const filePath = fm[file];
  if (!filePath || !fs.existsSync(filePath)) {
    event.sender.send('save-result', { success: false, error: `文件不存在: ${file}` });
    return;
  }
  try {
    let content;
    if (rawContent !== undefined) {
      content = rawContent;
    } else {
      content = fs.readFileSync(filePath, 'utf8');
      for (const [key, value] of Object.entries(params)) {
        content = applyReplacement(content, key, value);
      }
    }
    const bakPath = filePath + '.bak';
    if (fs.existsSync(filePath)) {
      fs.copyFileSync(filePath, bakPath);
    }
    fs.writeFileSync(filePath, content, 'utf8');
    event.sender.send('save-result', { success: true, backup: bakPath });
  } catch (e) {
    event.sender.send('save-result', { success: false, error: e.message });
  }
});

ipcMain.on('save-multiple', (event, { version, files }) => {
  const fm = getFileMap(version);
  const results = [];
  for (const { file, content } of files) {
    const filePath = fm[file];
    if (!filePath) {
      results.push({ file, success: false, error: '未知文件' });
      continue;
    }
    try {
      const bakPath = filePath + '.bak';
      if (fs.existsSync(filePath)) fs.copyFileSync(filePath, bakPath);
      fs.writeFileSync(filePath, content, 'utf8');
      results.push({ file, success: true, backup: bakPath });
    } catch (e) {
      results.push({ file, success: false, error: e.message });
    }
  }
  event.sender.send('save-multiple-result', results);
});

function applyReplacement(content, param, value) {
  const replacements = getReplacements(value);
  if (replacements[param]) {
    const { pattern, replacement } = replacements[param];
    return content.replace(pattern, replacement);
  }
  return content;
}

function getReplacements(value) {
  return {
    // === 全局CSS变量 ===
    'panelBg':       { pattern: /(--panel-bg:\s*)[^;]+/, replacement: `$1${value}` },
    'cardBg':        { pattern: /(--card-bg:\s*)[^;]+/, replacement: `$1${value}` },
    'configBg':      { pattern: /(--config-bg:\s*)[^;]+/, replacement: `$1${value}` },
    'cardBorder':    { pattern: /(--card-border:\s*)[^;]+/, replacement: `$1${value}` },
    'textMuted':     { pattern: /(--text-muted:\s*)[^;]+/, replacement: `$1${value}` },
    'textColor':     { pattern: /(--text-color:\s*)[^;]+/, replacement: `$1${value}` },
    'textPrimary':   { pattern: /(--text-primary:\s*)[^;]+/, replacement: `$1${value}` },

    // === 面板 ===
    'panelWidth':    { pattern: /(\.panel\s*\{[^}]*?width:\s*)[^;]+/, replacement: `$1${value}` },
    'panelRadius':   { pattern: /(\.panel\s*\{[^}]*?border-radius:\s*)[^;]+/, replacement: `$1${value}` },
    'panelPadding':  { pattern: /(\.panel\s*\{[^}]*?padding:\s*)[^;]+/, replacement: `$1${value}` },
    'flexGap':       { pattern: /(\.panel\s*\{[^}]*?gap:\s*)[^;]+/, replacement: `$1${value}` },

    // === 标题 ===
    'titleFontSize':     { pattern: /(\.title\s*\{[^}]*?font-size:\s*)[^;]+/, replacement: `$1${value}` },
    'titleFontWeight':   { pattern: /(\.title\s*\{[^}]*?font-weight:\s*)[^;]+/, replacement: `$1${value}` },
    'titleColor':        { pattern: /(\.title\s*\{[^}]*?color:\s*)[^;]+/, replacement: `$1${value}` },
    'titleLetterSpacing':{ pattern: /(\.title\s*\{[^}]*?letter-spacing:\s*)[^;]+/, replacement: `$1${value}` },
    'proTitleFontSize':  { pattern: /(\.title\.pro-title\s*\{[^}]*?font-size:\s*)[^;]+/, replacement: `$1${value}` },
    'proTitleGradient':  { pattern: /(\.title\.pro-title\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'proTitleAnimDuration': { pattern: /(animation:\s*slowFlow\s*)[\d.]+s/, replacement: `$1${value}s` },

    // === 等级标 ===
    'levelFreeBg':   { pattern: /(\.level-free\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'levelFreeText': { pattern: /(\.level-free\s*\{[^}]*?color:\s*)[^;]+/, replacement: `$1${value}` },
    'levelBasicBg':  { pattern: /(\.level-basic\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'levelBasicText':{ pattern: /(\.level-basic\s*\{[^}]*?color:\s*)[^;]+/, replacement: `$1${value}` },
    'levelProBg':    { pattern: /(\.level-pro\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'levelProText':  { pattern: /(\.level-pro\s*\{[^}]*?color:\s*)[^;]+/, replacement: `$1${value}` },
    'proUltimateFontSize': { pattern: /(\.level-badge\.level-pro-ultimate\s*\{[^}]*?font-size:\s*)[^;]+/, replacement: `$1${value}` },
    'proUltimateGradient': { pattern: /(\.level-badge\.level-pro-ultimate\s*\{[^}]*?background-image:\s*)[^;]+/, replacement: `$1${value}` },
    'proUltimateAnimDuration': { pattern: /(\.level-badge\.level-pro-ultimate\s*\{[^}]*?animation:\s*slowFlow\s*)[\d.]+s/, replacement: `$1${value}s` },

    // === 版本号 ===
    'versionText':   { pattern: /(<div class="version">)([^<]+)(<\/div>)/, replacement: `$1${value}$3` },
    'versionColor':  { pattern: /(\.version\s*\{[^}]*?color:\s*)[^;]+/, replacement: `$1${value}` },
    'versionBg':     { pattern: /(\.version\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'versionPadding':{ pattern: /(\.version\s*\{[^}]*?padding:\s*)[^;]+/, replacement: `$1${value}` },
    'versionRadius': { pattern: /(\.version\s*\{[^}]*?border-radius:\s*)[^;]+/, replacement: `$1${value}` },

    // === 卡片/Logo/光晕 ===
    'cardRadius':       { pattern: /(\.card\s*\{[^}]*?border-radius:\s*)[^;]+/, replacement: `$1${value}` },
    'cardPadding':      { pattern: /(\.card\s*\{[^}]*?padding:\s*)[^;]+/, replacement: `$1${value}` },
    'cardBorderColor':  { pattern: /(\.card\s*\{[^}]*?border:\s*[^;]*?)(#[0-9a-fA-F]{3,6})/, replacement: `$1${value}` },
    'cardLabelColor':   { pattern: /(\.card-label\s*\{[^}]*?color:\s*)[^;]+/, replacement: `$1${value}` },
    'cardLabelFontSize':{ pattern: /(\.card-label\s*\{[^}]*?font-size:\s*)[^;]+/, replacement: `$1${value}` },
    'cardValueFontSize':{ pattern: /(\.card-value\s*\{[^}]*?font-size:\s*)[^;]+/, replacement: `$1${value}` },
    'logoSize':         { pattern: /(\.logo-wrapper\s*\{[^}]*?width:\s*)\d+px/, replacement: `$1${value}px` },
    'logoSpinDuration': { pattern: /(\.spin\s*\{[^}]*?animation:\s*spin\s*)[\d.]+s/, replacement: `$1${value}s` },
    'glowRedColor':     { pattern: /(\.glow-red[^}]*?box-shadow:[^;]*?)(#[0-9a-fA-F]{3,6})/, replacement: `$1${value}` },
    'glowRedSize':      { pattern: /(\.glow-red[^}]*?box-shadow:\s*0 0 )(\d+)px/, replacement: `$1${value}px` },
    'glowRedOpacity':   { pattern: /(\.glow-red[^}]*?opacity:\s*)[^;]+/, replacement: `$1${value}` },
    'glowGreenColor':   { pattern: /(\.glow-green[^}]*?box-shadow:[^;]*?)(#[0-9a-fA-F]{3,6})/, replacement: `$1${value}` },
    'glowProColor':     { pattern: /(\.glow-pro[^}]*?box-shadow:[^;]*?)(#[0-9a-fA-F]{3,6})/, replacement: `$1${value}` },
    'breatheMax':       { pattern: /(@keyframes breathe\s*\{[^}]*?50%[^}]*?box-shadow:\s*0 0 )(\d+)px/, replacement: `$1${value}px` },
    'breatheDuration':  { pattern: /(\.glow-green\.active\s*\{[^}]*?animation:\s*breathe\s*)[\d.]+s/, replacement: `$1${value}s` },
    'breatheProMax':    { pattern: /(@keyframes breathe-pro\s*\{[^}]*?50%[^}]*?box-shadow:\s*0 0 )(\d+)px/, replacement: `$1${value}px` },
    'breatheProDuration':{ pattern: /(\.glow-pro\.active\s*\{[^}]*?animation:\s*breathe-pro\s*)[\d.]+s/, replacement: `$1${value}s` },

    // === 徽章 ===
    'badgeGreenBg':     { pattern: /(\.badge\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'badgeGreenText':   { pattern: /(\.badge\s*\{[^}]*?color:\s*)[^;]+/, replacement: `$1${value}` },
    'badgeRedBg':       { pattern: /(\.badge\.red\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'badgeRedText':     { pattern: /(\.badge\.red\s*\{[^}]*?color:\s*)[^;]+/, replacement: `$1${value}` },
    'badgeYellowBg':    { pattern: /(\.badge\.yellow\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'badgeYellowText':  { pattern: /(\.badge\.yellow\s*\{[^}]*?color:\s*)[^;]+/, replacement: `$1${value}` },

    // === 心电图 ===
    'ecgLineColor': { pattern: /(\.ecg-line[^}]*?stroke:\s*)[^;]+/, replacement: `$1${value}` },
    'ecgTimeout':   { pattern: /(const ecgTimeout\s*=\s*)\d+/, replacement: `$1${value}` },

    // === 设备列表 ===
    'deviceListBg':         { pattern: /(\.dynamic\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'dynamicRadius':        { pattern: /(\.dynamic\s*\{[^}]*?border-radius:\s*)[^;]+/, replacement: `$1${value}` },
    'rowsGap':              { pattern: /(\.device-list\s*\{[^}]*?gap:\s*)[^;]+/, replacement: `$1${value}` },
    'headerRowBorderColor': { pattern: /(\.device-header-row\s*\{[^}]*?border-bottom:\s*[^;]*?)(#[0-9a-fA-F]{3,6})/, replacement: `$1${value}` },
    'rowBorderColor':       { pattern: /(\.device-row\s*\{[^}]*?border-bottom:\s*[^;]*?)(#[0-9a-fA-F]{3,6})/, replacement: `$1${value}` },
    'deviceWsFontSize':     { pattern: /(\.device-ws\s*\{[^}]*?font-size:\s*)[^;]+/, replacement: `$1${value}` },
    'deviceWsWeight':       { pattern: /(\.device-ws\s*\{[^}]*?font-weight:\s*)[^;]+/, replacement: `$1${value}` },
    'localBadgeColor':      { pattern: /(\.local-badge\s*\{[^}]*?color:\s*)[^;]+/, replacement: `$1${value}` },
    'localBadgeFontSize':   { pattern: /(\.local-badge\s*\{[^}]*?font-size:\s*)[^;]+/, replacement: `$1${value}` },
    'deviceIpFontSize':     { pattern: /(\.device-ip-line\s*\{[^}]*?font-size:\s*)[^;]+/, replacement: `$1${value}` },
    'latencyGreen':         { pattern: /(\.latency-green\s*\{[^}]*?color:\s*)[^;]+/, replacement: `$1${value}` },
    'latencyRed':           { pattern: /(\.latency-red\s*\{[^}]*?color:\s*)[^;]+/, replacement: `$1${value}` },
    'pwdInputBg':           { pattern: /(\.device-password input\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'pwdInputBorder':       { pattern: /(\.device-password input\s*\{[^}]*?border:\s*[^;]*?)(#[0-9a-fA-F]{3,6})/, replacement: `$1${value}` },
    'pwdInputColor':        { pattern: /(\.device-password input\s*\{[^}]*?color:\s*)[^;]+/, replacement: `$1${value}` },

    // === 按钮 ===
    'connectBtnBg':     { pattern: /(\.action-btn\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'connectedBtnBg':   { pattern: /(\.action-btn\.connected\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'retryBtnBg':       { pattern: /(\.action-btn\.retry\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'offlineBtnBg':     { pattern: /(\.action-btn\.offline\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'connectingBtnBg':  { pattern: /(\.action-btn\.connecting\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'btnPrimaryBg':     { pattern: /(\.btn-primary\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'btnRunningBg':     { pattern: /(\.btn-primary\.running\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'btnStopBg':        { pattern: /(\.btn-stop\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'btnPrimaryHeight': { pattern: /(\.btn-primary\s*\{[^}]*?height:\s*)[^;]+/, replacement: `$1${value}` },
    'btnPrimaryRadius': { pattern: /(\.btn-primary\s*\{[^}]*?border-radius:\s*)[^;]+/, replacement: `$1${value}` },
    'btnStopSize':      { pattern: /(\.btn-stop\s*\{[^}]*?height:\s*)[^;]+/, replacement: `$1${value}` },
    'actionBtnHeight':  { pattern: /(\.action-btn\s*\{[^}]*?height:\s*)[^;]+/, replacement: `$1${value}` },
    'actionBtnRadius':  { pattern: /(\.action-btn\s*\{[^}]*?border-radius:\s*)[^;]+/, replacement: `$1${value}` },
    'metalShineDuration':{ pattern: /(animation:\s*metalShine\s*)[\d.]+s/, replacement: `$1${value}s` },
    'btnTransitionTime':{ pattern: /(transition:\s*all\s*)[\d.]+s/, replacement: `$1${value}s` },

    // === 配置面板 ===
    'configPanelRadius':    { pattern: /(\.config-panel\s*\{[^}]*?border-radius:\s*)[^;]+/, replacement: `$1${value}` },
    'selectBg':             { pattern: /(\.select-wrap select\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'selectRadius':         { pattern: /(\.select-wrap select\s*\{[^}]*?border-radius:\s*)[^;]+/, replacement: `$1${value}` },
    'modalBtnColor':        { pattern: /(\.modal-btn\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'webAuthLabelColor':    { pattern: /(#webAuthLabel\s*\{[^}]*?color:\s*)[^;]+/, replacement: `$1${value}` },
    'configManagerBg':      { pattern: /(\.config-manager-modal\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'deleteBtnColor':       { pattern: /(\.delete-config-btn\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },

    // === 成功提示区 ===
    'successBg':            { pattern: /(\.success-container\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'successRadius':        { pattern: /(\.success-container\s*\{[^}]*?border-radius:\s*)[^;]+/, replacement: `$1${value}` },
    'successMaxHeight':     { pattern: /(\.success-container\.expanded\s*\{[^}]*?max-height:\s*)[^;]+/, replacement: `$1${value}` },
    'successTitleText':     { pattern: /window\.successTitleText = '[^']*';/, replacement: `window.successTitleText = '${value}';` },
    'successTitleFontSize': { pattern: /(\.success-title\s*\{[^}]*?font-size:\s*)[^;]+/, replacement: `$1${value}` },
    'successTitleWeight':   { pattern: /(\.success-title\s*\{[^}]*?font-weight:\s*)[^;]+/, replacement: `$1${value}` },
    'successTitleColor':    { pattern: /(\.success-title\s*\{[^}]*?color:\s*)[^;]+/, replacement: `$1${value}` },
    'urlGreen':             { pattern: /(\.url-item span\s*\{[^}]*?color:\s*)[^;]+/, replacement: `$1${value}` },
    'urlTextColor':         { pattern: /(\.url-item div\s*\{[^}]*?color:\s*)[^;]+/, replacement: `$1${value}` },
    'blessText':            { pattern: /window\.blessText = '[^']*';/, replacement: `window.blessText = '${value}';` },
    'blessFontSize':        { pattern: /(\.bless\s*\{[^}]*?font-size:\s*)[^;]+/, replacement: `$1${value}` },
    'blessColor':           { pattern: /(\.bless\s*\{[^}]*?color:\s*)[^;]+/, replacement: `$1${value}` },

    // === 页脚 ===
    'footerBg':         { pattern: /(\.footer\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'footerPaddingTop': { pattern: /(\.footer\s*\{[^}]*?padding-top:\s*)[^;]+/, replacement: `$1${value}` },
    'footerGap':        { pattern: /(\.footer-right\s*\{[^}]*?gap:\s*)[^;]+/, replacement: `$1${value}` },
    'footerLeftGap':    { pattern: /(\.footer-left\s*\{[^}]*?gap:\s*)[^;]+/, replacement: `$1${value}` },
    'footerNoteText':   { pattern: /(<div class="footer-note">)([^<]+)(<\/div>)/, replacement: `$1${value}$3` },
    'footerNoteColor':  { pattern: /(\.footer-note\s*\{[^}]*?color:\s*)[^;]+/, replacement: `$1${value}` },

    // === LED指示 ===
    'ledGreenColor':    { pattern: /(\.led-dot\.green\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'ledYellowColor':   { pattern: /(\.led-dot\.yellow\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'ledRedColor':      { pattern: /(\.led-dot\.red\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'ledSize':          { pattern: /(\.led-dot\s*\{[^}]*?width:\s*)\d+px/, replacement: `$1${value}px` },
    'ledGlowSize':      { pattern: /(\.led-dot\.green\s*\{[^}]*?box-shadow:\s*0 0 )(\d+)px/, replacement: `$1${value}px` },

    // === 图标按钮 ===
    'iconBtnColor':     { pattern: /(\.icon-btn\s*\{[^}]*?color:\s*)[^;]+/, replacement: `$1${value}` },
    'iconBtnHoverBg':   { pattern: /(\.icon-btn:hover\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'iconBtnBorder':    { pattern: /(\.icon-btn\s*\{[^}]*?border:\s*[^;]*?)(#[0-9a-fA-F]{3,6})/, replacement: `$1${value}` },
    'iconBtnSize':      { pattern: /(\.icon-btn\s*\{[^}]*?width:\s*)\d+px/, replacement: `$1${value}px` },
    'iconBtnRadius':    { pattern: /(\.icon-btn\s*\{[^}]*?border-radius:\s*)\d+px/, replacement: `$1${value}px` },

    // === 工具提示 ===
    'tooltipBg':        { pattern: /(\.icon-btn \.tooltip-text\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'tooltipColor':     { pattern: /(\.icon-btn \.tooltip-text\s*\{[^}]*?color:\s*)[^;]+/, replacement: `$1${value}` },
    'tooltipFontSize':  { pattern: /(\.icon-btn \.tooltip-text\s*\{[^}]*?font-size:\s*)[^;]+/, replacement: `$1${value}` },

    // === 弹窗 ===
    'modalOverlayBg':   { pattern: /(\.modal-overlay\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'modalBoxBg':       { pattern: /(\.modal-box\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'modalBoxBorder':   { pattern: /(\.modal-box\s*\{[^}]*?border:\s*[^;]*?)(#[0-9a-fA-F]{3,6})/, replacement: `$1${value}` },
    'modalBoxRadius':   { pattern: /(\.modal-box\s*\{[^}]*?border-radius:\s*)[^;]+/, replacement: `$1${value}` },
    'modalBoxMinWidth': { pattern: /(\.modal-box\s*\{[^}]*?min-width:\s*)[^;]+/, replacement: `$1${value}` },
    'modalBoxPadding':  { pattern: /(\.modal-box\s*\{[^}]*?padding:\s*)[^;]+/, replacement: `$1${value}` },
    'modalTitleFontSize':   { pattern: /(\.modal-title\s*\{[^}]*?font-size:\s*)[^;]+/, replacement: `$1${value}` },
    'modalTitleFontWeight': { pattern: /(\.modal-title\s*\{[^}]*?font-weight:\s*)[^;]+/, replacement: `$1${value}` },
    'modalTitleColor':      { pattern: /(\.modal-title\s*\{[^}]*?color:\s*)[^;]+/, replacement: `$1${value}` },
    'modalCloseColor':      { pattern: /(\.modal-close\s*\{[^}]*?color:\s*)[^;]+/, replacement: `$1${value}` },
    'modalCloseHoverColor': { pattern: /(\.modal-close:hover\s*\{[^}]*?color:\s*)[^;]+/, replacement: `$1${value}` },
    'contextMenuBg':        { pattern: /(\.context-menu\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },
    'contextMenuBorder':    { pattern: /(\.context-menu\s*\{[^}]*?border:\s*[^;]*?)(#[0-9a-fA-F]{3,6})/, replacement: `$1${value}` },
    'contextMenuRadius':    { pattern: /(\.context-menu\s*\{[^}]*?border-radius:\s*)[^;]+/, replacement: `$1${value}` },
    'contextMenuHoverBg':   { pattern: /(\.context-menu li:hover\s*\{[^}]*?background:\s*)[^;]+/, replacement: `$1${value}` },

    // === Pro主题颜色 (theme0-6) ===
    ...[0,1,2,3,4,5,6].flatMap(i =>
      ['PanelBg','CardBg','ConfigBg','CardBorder','TextMuted'].map(v => ({
        key: `theme${i}${v}`,
        regex: new RegExp(`const theme${i}${v} = '[^']*';`),
        rep: `const theme${i}${v} = '${value}';`
      }))
    ).reduce((acc, {key, regex, rep}) => { acc[key] = { pattern: regex, replacement: rep }; return acc; }, {}),

    // === 后端参数 (device-manager.js) ===
    'fixedSocketPort':  { pattern: /(const fixedSocket\s*=\s*)\d+/, replacement: `$1${value}` },
    'cmdSocketPort':    { pattern: /(const cmdSocket\s*=\s*)\d+/, replacement: `$1${value}` },
    'scanInterval':     { pattern: /(setInterval\s*\(\s*\(\)\s*=>\s*\{?[^}]*scanDevices[^}]*\}\s*,\s*)\d+/, replacement: `$1${value}` },
    'heartbeatInterval': { pattern: /(heartbeatInterval\s*=\s*setInterval\s*\([^,]+,\s*)\d+/, replacement: `$1${value}` },
    'heartbeatTimeout':  { pattern: /(now\s*-\s*\(dev\.lastHeartbeatReply\s*\|\|\s*0\)\s*>\s*)\d+/, replacement: `$1${value}` },
    'listenInterval':    { pattern: /(listenInterval\s*=\s*setInterval\s*\([^,]+,\s*)\d+/, replacement: `$1${value}` },
    'saveStatusInterval':{ pattern: /(setInterval\s*\(\s*saveStatus\s*,\s*)\d+/, replacement: `$1${value}` },
    'maxForwarderRestarts': { pattern: /(const MAX_FORWARDER_RESTARTS\s*=\s*)\d+/, replacement: `$1${value}` },
    'forwarderRestartDelay':{ pattern: /(const FORWARDER_RESTART_DELAY\s*=\s*)\d+/, replacement: `$1${value}` },
    'udpKeepAliveInterval': { pattern: /(\/udpKeepAlive[^]*?setInterval[^,]+,\s*)\d+/, replacement: `$1${value}` },

    // === 前端JS参数 ===
    'pollInterval':         { pattern: /(setInterval\s*\(\s*APP\.refreshStatus\s*,\s*)\d+/, replacement: `$1${value}` },
    'connectTimeout':       { pattern: /(pendingTimeouts\.set\([^,]+,\s*setTimeout\s*\([^,]+,\s*)\d+/, replacement: `$1${value}` },
    'errorScrollInterval':  { pattern: /(APP\.errorTimer\s*=\s*setInterval\s*\([^,]+,\s*)\d+/, replacement: `$1${value}` },
    'errorExpire':          { pattern: /(now\s*-\s*e\.timestamp\)\s*<\s*)\d+/, replacement: `$1${value}` },
    'deviceUpdateInterval': { pattern: /(deviceUpdateInterval\s*=\s*setInterval\s*\([^,]+,\s*)\d+/, replacement: `$1${value}` },
    'cardRefreshInterval':  { pattern: /(cardRefreshInterval\s*=\s*setInterval\s*\([^,]+,\s*)\d+/, replacement: `$1${value}` },
    'wsReconnectInterval':  { pattern: /(wsReconnectInterval\s*=\s*)\d+/, replacement: `$1${value}` },
    'wsMaxReconnect':       { pattern: /(wsMaxReconnect\s*=\s*)\d+/, replacement: `$1${value}` },

    // === 启动按钮文本 ===
    'launchBtnText':        { pattern: /(>)[^<]*(<\/button>.*id="launchBtn")/, replacement: `$1${value}$2` },
    'stopBtnText':          { pattern: /(>)[^<]*(<\/div>.*id="stopBtn")/, replacement: `$1${value}$2` },
    'runningBtnText':       { pattern: /(\.btn-primary\.running.*?>)[^<]*</, replacement: `$1${value}<` },

    // === 设备列表/配置面板文字 ===
    'onlineDevicesTitle':   { pattern: /(<div class="device-header-row"><span class="[^"]*">)[^<]+/, replacement: `$1${value}` },
    'statusColumnTitle':    { pattern: /(<div class="col-status-header"[^>]*>)[^<]+/, replacement: `$1${value}` },
    'actionColumnTitle':    { pattern: /(<div class="col-action-header"[^>]*>)[^<]+/, replacement: `$1${value}` },
    'noDeviceText':         { pattern: /(<div class="no-device-hint">)[^<]+/, replacement: `$1${value}` },
    'scanBtnText':          { pattern: /(id="scanBtnHeader"[^>]*>)[^<]+/, replacement: `$1${value}` },
    'webAuthLabel':         { pattern: /(id="webAuthLabel"[^>]*>[^<]*<input[^>]*>)\s*[^<]+/, replacement: `$1${value}` },

    // === 成功提示区扩展 ===
    'copyToastText':      { pattern: /(copyToast\.textContent\s*=\s*')[^']*'/, replacement: `$1${value}'` },
    'defaultConfigTitle': { pattern: /(title\)\s*\|\|\s*')[^']*'/, replacement: `$1${value}'` },

    // === 服务状态文字 ===
    'serviceStatusRunning': { pattern: /(s\.running\s*\?\s*')[^']*'/, replacement: `$1${value}'` },
    'serviceStatusStopped':  { pattern: /(s\.running\s*\?\s*'[^']*'\s*:\s*')[^']*'/, replacement: `$1${value}'` },

    // === 设备列表文字 ===
    'versionTagPrefix': { pattern: /(version-tag">)v(?=\d)/, replacement: `$1${value}` },
    'localBadgeText':   { pattern: /(local-badge">\()[^)]*/, replacement: `$1${value}` },

    // === 后端参数 ===
    'scanInterval': { pattern: /(scanIntervalTimer\s*=\s*setInterval\s*\([\s\S]*?,\s*)\d+/, replacement: `$1${value}` },
  };
}

function extractAllParams(version) {
  const fm = getFileMap(version);
  const values = {};
  const read = (key) => { const fp = fm[key]; return (fp && fs.existsSync(fp)) ? fs.readFileSync(fp, 'utf8') : ''; };
  const allCss = read('common.css');
  const allHtml = read('index.html');
  const dmJs = read('device-manager.js');
  const coreJs = read('core.js');
  const dlJs = read('device-list.js');
  const cpJs = read('config-panel.js');
  const scJs = read('success-container.js');
  const hcJs = read('header-card.js');
  const lcJs = read('launcher.js');

  const cssMatch = (content, pattern) => { const m = content.match(pattern); return m ? m[1].trim() : null; };

  // CSS变量
  ['panelBg','cardBg','configBg','cardBorder','textMuted','textColor','textPrimary'].forEach(k => {
    const vn = k.replace('Bg','-bg').replace('Border','-border').replace('Muted','-muted').replace('Color','-color').replace('Primary','-primary');
    const m = allCss.match(new RegExp(`--${vn.replace(/-/g,'\\-')}:\\s*([^;]+)`));
    if (m) values[k] = m[1].trim();
  });

  // 通用CSS属性提取
  const simpleCss = [
    ['panelWidth','\.panel','width'], ['panelRadius','\.panel','border-radius'], ['panelPadding','\.panel','padding'], ['flexGap','\.panel','gap'],
    ['titleFontSize','\.title','font-size'], ['titleFontWeight','\.title','font-weight'], ['titleColor','\.title','color'], ['titleLetterSpacing','\.title','letter-spacing'],
    ['proTitleFontSize','\.title\\.pro-title','font-size'], ['proTitleGradient','\.title\\.pro-title','background'],
    ['levelFreeBg','\\.level-free','background'], ['levelFreeText','\\.level-free','color'],
    ['levelBasicBg','\\.level-basic','background'], ['levelBasicText','\\.level-basic','color'],
    ['levelProBg','\\.level-pro','background'], ['levelProText','\\.level-pro','color'],
    ['proUltimateFontSize','\\.level-badge\\.level-pro-ultimate','font-size'], ['proUltimateGradient','\\.level-badge\\.level-pro-ultimate','background-image'],
    ['versionColor','\\.version','color'], ['versionBg','\\.version','background'], ['versionPadding','\\.version','padding'], ['versionRadius','\\.version','border-radius'],
    ['cardRadius','\\.card','border-radius'], ['cardPadding','\\.card','padding'],
    ['cardLabelColor','\\.card-label','color'], ['cardLabelFontSize','\\.card-label','font-size'], ['cardValueFontSize','\\.card-value','font-size'],
    ['glowRedOpacity','\\.glow-red','opacity'], ['ecgLineColor','\\.ecg-line','stroke'],
    ['deviceListBg','\\.dynamic','background'], ['dynamicRadius','\\.dynamic','border-radius'], ['rowsGap','\\.device-list','gap'],
    ['deviceWsFontSize','\\.device-ws','font-size'], ['deviceWsWeight','\\.device-ws','font-weight'],
    ['localBadgeColor','\\.local-badge','color'], ['localBadgeFontSize','\\.local-badge','font-size'],
    ['deviceIpFontSize','\\.device-ip-line','font-size'],
    ['latencyGreen','\\.latency-green','color'], ['latencyRed','\\.latency-red','color'],
    ['pwdInputBg','\\.device-password\\s*input','background'], ['pwdInputColor','\\.device-password\\s*input','color'],
    ['connectBtnBg','\\.action-btn','background'], ['connectedBtnBg','\\.action-btn\\.connected','background'],
    ['retryBtnBg','\\.action-btn\\.retry','background'], ['offlineBtnBg','\\.action-btn\\.offline','background'],
    ['connectingBtnBg','\\.action-btn\\.connecting','background'],
    ['btnPrimaryBg','\\.btn-primary','background'], ['btnRunningBg','\\.btn-primary\\.running','background'], ['btnStopBg','\\.btn-stop','background'],
    ['btnPrimaryHeight','\\.btn-primary','height'], ['btnPrimaryRadius','\\.btn-primary','border-radius'],
    ['btnStopSize','\\.btn-stop','height'], ['actionBtnHeight','\\.action-btn','height'], ['actionBtnRadius','\\.action-btn','border-radius'],
    ['configPanelRadius','\\.config-panel','border-radius'], ['selectBg','\\.select-wrap\\s*select','background'],
    ['selectRadius','\\.select-wrap\\s*select','border-radius'], ['modalBtnColor','\\.modal-btn','background'],
    ['webAuthLabelColor','#webAuthLabel','color'], ['configManagerBg','\\.config-manager-modal','background'],
    ['deleteBtnColor','\\.delete-config-btn','background'],
    ['successBg','\\.success-container','background'], ['successRadius','\\.success-container','border-radius'],
    ['successMaxHeight','\\.success-container\\.expanded','max-height'],
    ['successTitleFontSize','\\.success-title','font-size'], ['successTitleWeight','\\.success-title','font-weight'],
    ['successTitleColor','\\.success-title','color'], ['urlGreen','\\.url-item\\s*span','color'],
    ['urlTextColor','\\.url-item\\s*div','color'], ['blessFontSize','\\.bless','font-size'], ['blessColor','\\.bless','color'],
    ['footerBg','\\.footer','background'], ['footerPaddingTop','\\.footer','padding-top'],
    ['footerGap','\\.footer-right','gap'], ['footerLeftGap','\\.footer-left','gap'], ['footerNoteColor','\\.footer-note','color'],
    ['ledGreenColor','\\.led-dot\\.green','background'], ['ledYellowColor','\\.led-dot\\.yellow','background'],
    ['ledRedColor','\\.led-dot\\.red','background'],
    ['iconBtnColor','\\.icon-btn','color'], ['iconBtnHoverBg','\\.icon-btn:hover','background'],
    ['tooltipBg','\\.icon-btn\\s*\\.tooltip-text','background'], ['tooltipColor','\\.icon-btn\\s*\\.tooltip-text','color'],
    ['tooltipFontSize','\\.icon-btn\\s*\\.tooltip-text','font-size'],
    ['modalOverlayBg','\\.modal-overlay','background'], ['modalBoxBg','\\.modal-box','background'],
    ['modalBoxRadius','\\.modal-box','border-radius'], ['modalBoxMinWidth','\\.modal-box','min-width'],
    ['modalBoxPadding','\\.modal-box','padding'],
    ['modalTitleFontSize','\\.modal-title','font-size'], ['modalTitleFontWeight','\\.modal-title','font-weight'],
    ['modalTitleColor','\\.modal-title','color'], ['modalCloseColor','\\.modal-close','color'],
    ['modalCloseHoverColor','\\.modal-close:hover','color'],
    ['contextMenuBg','\\.context-menu','background'], ['contextMenuRadius','\\.context-menu','border-radius'],
    ['contextMenuHoverBg','\\.context-menu\\s*li:hover','background'],
  ];

  simpleCss.forEach(([param, sel, prop]) => {
    if (values[param] !== undefined) return;
    const selEsc = sel.replace(/\./g, '\\.');
    const blk = allCss.match(new RegExp(`${selEsc}\\s*\\{([^}]+)\\}`, 'i'));
    if (blk) {
      const pm = blk[1].match(new RegExp(prop.replace(/-/g,'\\-') + ':\\s*([^;]+)','i'));
      if (pm) values[param] = pm[1].trim();
    }
  });

  // 数字类提取 (去掉px/s后缀)
  const numExtract = [
    ['logoSize', /\\.logo-wrapper\s*\{[^}]*?width:\s*(\d+)px/, allCss],
    ['logoSpinDuration', /animation:\s*spin\s*([\d.]+)s/, allCss],
    ['proTitleAnimDuration', /animation:\s*slowFlow\s*([\d.]+)s/, allCss],
    ['proUltimateAnimDuration', /\\.level-badge\\.level-pro-ultimate[^}]*?animation:\s*slowFlow\s*([\d.]+)s/, allCss],
    ['breatheDuration', /\\.glow-green\\.active[^}]*?animation:\s*breathe\s*([\d.]+)s/, allCss],
    ['breatheProDuration', /\\.glow-pro\\.active[^}]*?animation:\s*breathe-pro\s*([\d.]+)s/, allCss],
    ['metalShineDuration', /animation:\s*metalShine\s*([\d.]+)s/, allCss],
    ['btnTransitionTime', /transition:\s*all\s*([\d.]+)s/, allCss],
    ['breatheMax', /@keyframes breathe[^}]*?50%[^}]*?box-shadow:\s*0\s*0\s*(\d+)px/, allCss],
    ['breatheProMax', /@keyframes breathe-pro[^}]*?50%[^}]*?box-shadow:\s*0\s*0\s*(\d+)px/, allCss],
    ['glowRedSize', /box-shadow:\s*0\s*0\s*(\d+)px.*glow-red/, allCss],
    ['ledSize', /\\.led-dot\s*\{[^}]*?width:\s*(\d+)px/, allCss],
    ['ledGlowSize', /\\.led-dot\\.green[^}]*?box-shadow:\s*0\s*0\s*(\d+)px/, allCss],
    ['iconBtnSize', /\\.icon-btn\s*\{[^}]*?width:\s*(\d+)px/, allCss],
    ['iconBtnRadius', /\\.icon-btn\s*\{[^}]*?border-radius:\s*(\d+)px/, allCss],
  ];
  numExtract.forEach(([k, re, src]) => { const m=src.match(re); if(m) values[k]=m[1]; });

  // 颜色类
  const colorExtract = [
    ['cardBorderColor', /\\.card\s*\{[^}]*?border:[^;]*?(#[0-9a-fA-F]{3,8})/, allCss],
    ['glowRedColor', /glow-red[^}]*?box-shadow:[^;]*?(#[0-9a-fA-F]{3,8})/, allCss],
    ['glowGreenColor', /glow-green[^}]*?box-shadow:[^;]*?(#[0-9a-fA-F]{3,8})/, allCss],
    ['glowProColor', /glow-pro[^}]*?box-shadow:[^;]*?(#[0-9a-fA-F]{3,8})/, allCss],
    ['headerRowBorderColor', /\\.device-header-row\s*\{[^}]*?border-bottom:[^;]*?(#[0-9a-fA-F]{3,8})/, allCss],
    ['rowBorderColor', /\\.device-row\s*\{[^}]*?border-bottom:[^;]*?(#[0-9a-fA-F]{3,8})/, allCss],
    ['pwdInputBorder', /\\.device-password\s*input\s*\{[^}]*?border:[^;]*?(#[0-9a-fA-F]{3,8})/, allCss],
    ['iconBtnBorder', /\\.icon-btn\s*\{[^}]*?border:[^;]*?(#[0-9a-fA-F]{3,8})/, allCss],
    ['modalBoxBorder', /modal-box[^}]*?border:[^;]*?(#[0-9a-fA-F]{3,8})/, allCss],
    ['contextMenuBorder', /context-menu[^}]*?border:[^;]*?(#[0-9a-fA-F]{3,8})/, allCss],
  ];
  colorExtract.forEach(([k,re,src])=>{const m=src.match(re); if(m) values[k]=m[1];});

  // badge Bg/Text
  [
  ['badgeGreenBg',/\.badge\s*\{[^}]*?background:\s*([^;]+)/,allCss],
  ['badgeGreenText',/\.badge\s*\{[^}]*?color:\s*([^;]+)/,allCss],
  ['badgeRedBg',/\.badge\.red\s*\{[^}]*?background:\s*([^;]+)/,allCss],
  ['badgeRedText',/\.badge\.red\s*\{[^}]*?color:\s*([^;]+)/,allCss],
  ['badgeYellowBg',/\.badge\.yellow\s*\{[^}]*?background:\s*([^;]+)/,allCss],
  ['badgeYellowText',/\.badge\.yellow\s*\{[^}]*?color:\s*([^;]+)/,allCss],
  ].forEach(a=>{const m=a[2].match(a[1]); if(m) values[a[0]]=m[1].trim();});

  // JS数字参数
  const jsNum = [
    ['ecgTimeout', /const ecgTimeout\s*=\s*(\d+)/, dlJs],
    ['fixedSocketPort', /const fixedSocket\s*=\s*(\d+)/, dmJs],
    ['cmdSocketPort', /const cmdSocket\s*=\s*(\d+)/, dmJs],
    ['heartbeatInterval', /heartbeatInterval\s*=\s*setInterval[^,]+,\s*(\d+)/, dmJs],
    ['heartbeatTimeout', /now\s*-\s*\(dev\.lastHeartbeatReply\s*\|\|\s*0\)\s*>\s*(\d+)/, dmJs],
    ['listenInterval', /listenInterval\s*=\s*setInterval[^,]+,\s*(\d+)/, dmJs],
    ['saveStatusInterval', /setInterval\s*\(\s*saveStatus\s*,\s*(\d+)/, dmJs],
    ['maxForwarderRestarts', /const MAX_FORWARDER_RESTARTS\s*=\s*(\d+)/, dmJs],
    ['forwarderRestartDelay', /const FORWARDER_RESTART_DELAY\s*=\s*(\d+)/, dmJs],
    ['pollInterval', /APP\.refreshStatus[^,]+,\s*(\d+)/, coreJs],
    ['connectTimeout', /pendingTimeouts\.set\([^)]+,\s*(\d+)/, coreJs],
    ['errorScrollInterval', /APP\.errorTimer\s*=\s*setInterval[^,]+,\s*(\d+)/, coreJs],
    ['errorExpire', /\(now\s*-\s*e\.timestamp\)\s*<\s*(\d+)/, coreJs],
    ['deviceUpdateInterval', /deviceUpdateInterval\s*=\s*setInterval[^,]+,\s*(\d+)/, coreJs],
    ['cardRefreshInterval', /cardRefreshInterval\s*=\s*setInterval[^,]+,\s*(\d+)/, coreJs],
    ['wsReconnectInterval', /wsReconnectInterval\s*=\s*(\d+)/, coreJs],
    ['wsMaxReconnect', /wsMaxReconnect\s*=\s*(\d+)/, coreJs],
    ['scanInterval', /scanIntervalTimer\s*=\s*setInterval\s*\([^)]*?,\s*(\d+)/s, dmJs],
  ];
  jsNum.forEach(([k,re,src])=>{const m=src.match(re); if(m) values[k]=m[1];});

  // 文本类
  ['successTitleText','blessText'].forEach(k => {
    const m = scJs.match(new RegExp(`window\\.${k}\\s*=\\s*'([^']*)'`));
    if (m) values[k] = m[1];
  });
  const ctm = scJs.match(/copyToast\.textContent\s*=\s*'([^']*)'/);
  if (ctm) values.copyToastText = ctm[1];
  const dcm = scJs.match(/title\)\s*\|\|\s*'([^']*)'/);
  if (dcm) values.defaultConfigTitle = dcm[1];
  const srm = coreJs.match(/s\.running\s*\?\s*'([^']*)'\s*:\s*'([^']*)'/);
  if (srm) { values.serviceStatusRunning = srm[1]; values.serviceStatusStopped = srm[2]; }
  const vtm = dlJs.match(/version-tag">v([^<]*)/);
  if (vtm) values.versionTagPrefix = 'v';
  const lbm2 = dlJs.match(/local-badge">\(([^)]*)\)</);
  if (lbm2) values.localBadgeText = lbm2[1];
  const vm = allHtml.match(/<div class="version">([^<]*)<\/div>/);
  if (vm) values.versionText = vm[1];
  const fnm = allHtml.match(/<div class="footer-note">([^<]*)<\/div>/);
  if (fnm) values.footerNoteText = fnm[1];
  const odm = dlJs.match(/<div class="device-header-row"><span class="[^"]*">([^<]+)/);
  if (odm) values.onlineDevicesTitle = odm[1];
  const ndm = dlJs.match(/<div class="no-device-hint">([^<]+)/);
  if (ndm) values.noDeviceText = ndm[1];
  const sbm = dlJs.match(/id="scanBtnHeader"[^>]*>([^<]+)/);
  if (sbm) values.scanBtnText = sbm[1];
  const wam = (read('config-panel.html') || '').match(/id="webAuthLabel"[^>]*>[^<]*<input[^>]*>\s*([^<]+)/);
  if (wam) values.webAuthLabel = wam[1];

  // 按钮文本类
  const lbm = allHtml.match(/>([^<]*)<\/button>[^<]*id="launchBtn"/);
  if (lbm) values.launchBtnText = lbm[1];
  const sbm2 = allHtml.match(/id="stopBtn"[^>]*>[^<]*<[^>]*>([^<]*)<[^>]*>/);
  if (sbm2) values.stopBtnText = sbm2[1];
  const rbm = coreJs.match(/\\.btn-primary\\.running[^>]*>([^<]*)</);
  if (rbm) values.runningBtnText = rbm[1];

  // Pro主题
  if (version === 'pro') {
    for (let i = 0; i < 7; i++) {
      ['PanelBg','CardBg','ConfigBg','CardBorder','TextMuted'].forEach(v => {
        const m = allHtml.match(new RegExp(`const theme${i}${v}\\s*=\\s*'([^']*)'`));
        if (m) values[`theme${i}${v}`] = m[1];
      });
    }
  }

  return values;
}

ipcMain.on('extract-all-params', (event, version) => {
  try {
    const vals = extractAllParams(version);
    event.sender.send('all-params', vals);
  } catch(e) {
    event.sender.send('all-params', {});
  }
});

ipcMain.on('load-help-file', (event) => {
  const helpPath = path.join(BASE_DIR, 'help.html');
  try {
    if (fs.existsSync(helpPath)) {
      event.sender.send('help-file-content', fs.readFileSync(helpPath, 'utf8'));
    } else {
      event.sender.send('help-file-content', '');
    }
  } catch (e) {
    event.sender.send('help-file-content', '');
  }
});

ipcMain.on('save-help-file', (event, content) => {
  const helpPath = path.join(BASE_DIR, 'help.html');
  try {
    const bakPath = helpPath + '.bak';
    if (fs.existsSync(helpPath)) fs.copyFileSync(helpPath, bakPath);
    fs.writeFileSync(helpPath, content, 'utf8');
    event.sender.send('save-result', { success: true, backup: bakPath });
  } catch (e) {
    event.sender.send('save-result', { success: false, error: e.message });
  }
});

ipcMain.on('restart-app', () => {
  const launcherDir = BASE_DIR;
  try {
    process.chdir(launcherDir);
    execSync('npm start', { stdio: 'ignore', detached: true });
    app.quit();
  } catch (e) {
    console.error('Restart failed:', e.message);
  }
});

ipcMain.handle('open-file-dialog', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [{ name: 'JavaScript/HTML/CSS', extensions: ['js', 'html', 'css', 'json'] }]
  });
  return result;
});

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());