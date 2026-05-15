const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

let mainWindow = null;
let backendProcess = null;
let featureLevel = 'free';

function detectDebugger() {
  if (process.env.ELECTRON_RUN_AS_NODE) {
    console.error('[Security] ELECTRON_RUN_AS_NODE detected');
    app.quit();
    return;
  }
  if (process.argv.includes('--inspect') || process.argv.includes('--inspect-brk') || process.argv.includes('--remote-debugging-port')) {
    console.error('[Security] Debug flags detected');
    app.quit();
    return;
  }
}

function antiDebugLoop() {
  setInterval(() => {
    try {
      const start = Date.now();
      debugger;
      const elapsed = Date.now() - start;
      if (elapsed > 100) {
        console.error('[Security] Debugger pause detected');
        app.quit();
      }
    } catch (e) {}
  }, 5000);
}

function startBackend() {
  return new Promise((resolve, reject) => {
    backendProcess = spawn('node', [path.join(__dirname, 'launcher.js')], {
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: __dirname
    });
    backendProcess.stdout.on('data', (data) => {
      const text = data.toString();
      process.stdout.write(text);
      
      // 解析授权等级
      const levelMatch = text.match(/FEATURE_LEVEL:\s*(\w+)/);
      if (levelMatch) {
        featureLevel = levelMatch[1];
        console.log(`[Main] 检测到授权等级: ${featureLevel}`);
      }
      
      if (text.includes('OSCscript backend running')) {
        resolve();
      }
    });
    backendProcess.stderr.on('data', (data) => {
      process.stderr.write(data);
    });
    backendProcess.on('error', (err) => {
      reject(err);
    });
  });
}

ipcMain.handle('show-save-dialog', async (event, options) => {
  const win = mainWindow || BrowserWindow.getFocusedWindow();
  const result = await dialog.showSaveDialog(win, options);
  if (!result.canceled && result.filePath) {
    return result.filePath;
  }
  return null;
});

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 454,
    height: 800,
    resizable: false,
    frame: false,
    transparent: true,
    titleBarStyle: 'hiddenInset',
    maximizable: false,
    fullscreenable: false,
    hasShadow: true,
    icon: path.join(__dirname, 'img', 'SOS.png'),
    webPreferences: {
      backgroundThrottling: false,
      devTools: false,
      nodeIntegration: true,
      contextIsolation: false,
      webSecurity: true,
      allowRunningInsecureContent: false
    }
  });
  
  // 根据授权等级加载对应版本的前端
  const indexPath = `version/${featureLevel}/index.html`;
  const loadUrl = `http://127.0.0.1:31416/${indexPath}`;
  console.log(`[Main] 加载前端: ${loadUrl}`);
  mainWindow.loadURL(loadUrl);
  
  mainWindow.on('closed', () => { mainWindow = null; });

  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.key === 'F12' || input.key === 'F5' ||
        (input.control && input.key === 'r') ||
        (input.meta && input.key === 'r')) {
      event.preventDefault();
    }
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('http://127.0.0.1:') && !url.startsWith('http://localhost:')) {
      event.preventDefault();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(() => {
    return { action: 'deny' };
  });

  ipcMain.on('resize-window', (event, data) => {
    if (mainWindow && data && typeof data.height === 'number') {
      const roundedHeight = Math.round(data.height);
      mainWindow.setContentSize(454, roundedHeight);
    }
  });

  ipcMain.on('restart-app', () => {
    try { fs.unlinkSync('/tmp/oscscript_instance.lock'); } catch(e) { console.error('[Main] 清理锁文件失败:', e.message); }

    function doRelaunch() {
        app.relaunch();
        app.exit(0);
    }

    if (backendProcess && !backendProcess.killed) {
        const dying = backendProcess;
        backendProcess = null;
        let done = false;
        dying.once('exit', () => { if (!done) { done = true; doRelaunch(); } });
        try { dying.kill('SIGTERM'); } catch(e) {}
        setTimeout(() => {
            if (!done) {
                done = true;
                try { dying.kill('SIGKILL'); } catch(e) {}
                doRelaunch();
            }
        }, 3000);
    } else {
        doRelaunch();
    }
});

  ipcMain.on('open-fullscreen', (event, url) => {
    const win = new BrowserWindow({
      width: 1200,
      height: 800,
      title: 'OSCscript',
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true
      }
    });
    win.loadURL(url);
    win.on('closed', () => {});
  });
}

app.commandLine.appendSwitch('disable-http-cache');
app.commandLine.appendSwitch('disable-features', 'OutOfBlinkCors');

app.whenReady().then(async () => {
  detectDebugger();
  antiDebugLoop();
  try { 
    await startBackend(); 
    createWindow(); 
  }
  catch (err) { 
    console.error('Failed to start backend:', err); 
    app.quit(); 
  }
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
app.on('before-quit', () => { if (backendProcess && !backendProcess.killed) backendProcess.kill('SIGKILL'); });