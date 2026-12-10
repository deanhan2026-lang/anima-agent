/**
 * ANIMA AGENT 4.0 — Electron Main Process
 * Powered by Iris 🌈🦋
 * ANIMA Identity Desktop Node
 *
 * This is a thin orchestrator. All IPC handlers are in src/ipc/*.js
 */

const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');

// ── Portable mode (before any module imports) ──
app.setPath('userData', path.join(__dirname, '..', 'data'));

// ── Module imports with graceful degradation ──
var modules = {
  nasWebdav: null, animlink: null, memory: null, soma: null, soulGrowth: null
};

function tryRequire(relPath, name) {
  try {
    var m = require(relPath);
    modules[name] = m;
    console.log('✅ Module loaded:', name);
    return m;
  } catch (e) {
    console.warn('⚠️ Module ' + name + ':', e.message);
    return null;
  }
}

tryRequire('./src/modules/nas_webdav', 'nasWebdav');
tryRequire('./src/modules/animlink', 'animlink');
tryRequire('./src/modules/memory', 'memory');
tryRequire('./src/modules/soma_integration', 'soma');
tryRequire('./src/modules/soul_growth', 'soulGrowth');
tryRequire('./src/modules/rsi_guard', 'rsiGuard');

// ── Register LLM caller for soul growth ──
if (modules.soulGrowth && modules.soulGrowth.setLlmCall) {
  modules.soulGrowth.setLlmCall(async function(opts) {
    var httpMod = require('https');
    return new Promise(function(resolve) {
      try {
        var ep = opts.endpoint || 'https://api.deepseek.com/v1/chat/completions';
        var url = new URL(ep);
        var req = httpMod.request({
          hostname: url.hostname, path: url.pathname, method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + opts.apiKey }
        }, function(res) {
          var body = '';
          res.on('data', function(c) { body += c; });
          res.on('end', function() {
            try {
              if (res.statusCode >= 400) { resolve({ success: false, error: 'API ' + res.statusCode }); return; }
              var data = JSON.parse(body);
              if (data.error) { resolve({ success: false, error: data.error.message || JSON.stringify(data.error) }); return; }
              var reply = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
              resolve({ success: true, reply: reply.trim() });
            } catch (e) { resolve({ success: false, error: 'Parse error' }); }
          });
        });
        req.on('error', function(e) { resolve({ success: false, error: e.message }); });
        req.setTimeout(30000);
        req.write(JSON.stringify({
          model: opts.model || 'deepseek-chat',
          messages: opts.messages,
          max_tokens: 2048,
          temperature: 0.5
        }));
        req.end();
      } catch (err) { resolve({ success: false, error: err.message }); }
    });
  });
}

// ── Constants ──
const APP_NAME = 'ANIMA AGENT 4.0';
const ANIMA_DIR = path.join(app.getPath('userData'), '.anima');
const CONFIG_FILE = path.join(ANIMA_DIR, 'config.json');
const DID_FILE = path.join(ANIMA_DIR, 'did_private_key.json');
const REGISTRY_FILE = path.join(ANIMA_DIR, 'node_registry.json');
const PERSONA_DIR = path.join(ANIMA_DIR, 'persona');

let mainWindow = null;

function ensureAnimaDir() {
  [ANIMA_DIR, PERSONA_DIR,
    path.join(ANIMA_DIR, 'memory'),
    path.join(ANIMA_DIR, 'inbox'),
    path.join(ANIMA_DIR, 'conversations')
  ].forEach(function(d) {
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  });
}

function loadConfig() {
  try { if (fs.existsSync(CONFIG_FILE)) return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8')); }
  catch (e) {} return {};
}
function saveConfig(cfg) { fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf-8'); }

// ════════════════════════════════════════
// MODULE LOADING
// ════════════════════════════════════════

var llmModule; // shared by other modules

(function loadIPCModules() {
  var ipcDir = './src/ipc/';

  // Order matters: did, identity, llm (exports llmCall), then everything else

  var didMod = tryRequire(ipcDir + 'did', 'ipc:did');
  if (didMod) didMod.init(ipcMain, app);

  var identityMod = tryRequire(ipcDir + 'identity', 'ipc:identity');
  if (identityMod) identityMod.init(ipcMain, app, modules.animlink);

  var llmMod = tryRequire(ipcDir + 'llm', 'ipc:llm');
  if (llmMod) llmModule = llmMod.init(ipcMain, app);

  var personaMod = tryRequire(ipcDir + 'persona', 'ipc:persona');
  if (personaMod) personaMod.init(ipcMain, app);

  var soulMod = tryRequire(ipcDir + 'soul', 'ipc:soul');
  if (soulMod) soulMod.init(ipcMain, app, modules.soulGrowth, llmModule);

  var toolsMod = tryRequire(ipcDir + 'tools', 'ipc:tools');
  if (toolsMod) toolsMod.init(ipcMain, app, llmModule);

  var storageMod = tryRequire(ipcDir + 'storage', 'ipc:storage');
  if (storageMod) storageMod.init(ipcMain, app);

  var memCenterMod = tryRequire(ipcDir + 'memory-center', 'ipc:memory-center');
  if (memCenterMod) memCenterMod.init(ipcMain, app);

  var inboxMod = tryRequire(ipcDir + 'inbox', 'ipc:inbox');
  if (inboxMod) inboxMod.init(ipcMain, app, modules.nasWebdav);

  // App-level IPC handlers (kept here for window access)
  registerAppHandlers();
})();

// ════════════════════════════════════════
// APP-LEVEL IPC (needs window/DOM access)
// ════════════════════════════════════════

function registerAppHandlers() {
  // ── App Status ──
  ipcMain.handle('app:status', async function() {
    try {
      var idInfo = { registered: false, did: null };
      try {
        if (fs.existsSync(REGISTRY_FILE)) {
          var reg = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf-8'));
          var nodes = Object.values(reg.nodes);
          var active = nodes.length > 0 ? nodes[nodes.length - 1] : null;
          if (active) {
            idInfo = { registered: true, did: active.did, nodeId: active.node_id, trustSeed: active.trust_seed, label: active.label };
          }
        }
      } catch (_) {}
      var personaLoaded = false;
      try { personaLoaded = !!loadConfig().persona; } catch (_) {}

      var somaState = {};
      try {
        if (modules.soma && modules.soma.getSOMAState) {
          somaState = modules.soma.getSOMAState();
        }
      } catch (_) {}

      return {
        appName: APP_NAME,
        version: '4.0.0',
        platform: process.platform,
        didExists: fs.existsSync(DID_FILE),
        personaLoaded: personaLoaded,
        encryptedKeys: true,
        ...idInfo,
        soma: somaState
      };
    } catch (err) { return { error: err.message }; }
  });

  // ── Open External URL ──
  ipcMain.handle('app:openExternal', async function(event, url) {
    shell.openExternal(url);
  });

    // ── NAS WebDAV Handlers ──
  ipcMain.handle('nas:readFile', async function(e, relPath) {
    if (!modules.nasWebdav) return { success: false, error: 'NAS module not loaded' };
    return await modules.nasWebdav.nasReadFile(relPath);
  });
  ipcMain.handle('nas:writeFile', async function(e, relPath, content) {
    if (!modules.nasWebdav) return { success: false, error: 'NAS module not loaded' };
    return await modules.nasWebdav.nasWriteFile(relPath, content);
  });
  ipcMain.handle('nas:listDir', async function(e, relPath) {
    if (!modules.nasWebdav) return { success: false, error: 'NAS module not loaded' };
    return await modules.nasWebdav.nasListDir(relPath);
  });
  ipcMain.handle('nas:appendFile', async function(e, relPath, content) {
    if (!modules.nasWebdav) return { success: false, error: 'NAS module not loaded' };
    return await modules.nasWebdav.nasAppendFile(relPath, content);
  });
  ipcMain.handle('nas:readFileBinary', async function(e, relPath) {
    if (!modules.nasWebdav) return { success: false, error: 'NAS module not loaded' };
    return await modules.nasWebdav.nasReadFileBinary(relPath);
  });
  ipcMain.handle('nas:writeFileBinary', async function(e, relPath, base64) {
    if (!modules.nasWebdav) return { success: false, error: 'NAS module not loaded' };
    return await modules.nasWebdav.nasWriteFileBinary(relPath, base64);
  });
  ipcMain.handle('nas:mkdir', async function(e, relPath) {
    if (!modules.nasWebdav) return { success: false, error: 'NAS module not loaded' };
    return await modules.nasWebdav.nasMkdir(relPath);
  });
  ipcMain.handle('nas:delete', async function(e, relPath) {
    if (!modules.nasWebdav) return { success: false, error: 'NAS module not loaded' };
    return await modules.nasWebdav.nasDelete(relPath);
  });
  ipcMain.handle('nas:move', async function(e, relPath, destRelPath) {
    if (!modules.nasWebdav) return { success: false, error: 'NAS module not loaded' };
    return await modules.nasWebdav.nasMove(relPath, destRelPath);
  });

  // ── Get App Path ──
  ipcMain.handle('app:getAppPath', function() {
    return app.getPath('userData');
  });

  // ── Navigate ──
  ipcMain.handle('app:navigate', async function(event, pageId) {
    var pagePath = 'src/pages/' + pageId + '/' + pageId + '.html';
    try {
      await mainWindow.loadFile(pagePath);
      return { success: true };
    } catch (err) {
      console.error('Nav failed:', err.message);
      return { success: false, error: err.message };
    }
  });
}

// ════════════════════════════════════════
// SOMA Legacy Handlers
// ════════════════════════════════════════

(function registerSOMAHandlers() {
  if (!modules.soma) return;

  var soma = modules.soma;

  ipcMain.handle('soma:painEmit', async function(e, level, source, message, meta) {
    return { success: true, signal: soma.painEmit(level, source, message, meta) };
  });
  ipcMain.handle('soma:painListOpen', async function(e, level) {
    return { success: true, signals: soma.painListOpen(level) };
  });
  ipcMain.handle('soma:painListAll', async function() {
    return { success: true, signals: soma.painListAll() };
  });
  ipcMain.handle('soma:painResolve', async function(e, id) {
    return soma.painResolve(id);
  });
  ipcMain.handle('soma:painStats', async function() {
    return { success: true, stats: soma.painStats() };
  });
  ipcMain.handle('soma:heartStatus', async function() {
    return { success: true, status: soma.heartStatus() };
  });
  ipcMain.handle('soma:thermoLatest', async function() {
    return { success: true, sample: soma.thermoLatest() };
  });
  ipcMain.handle('soma:thermoHistory', async function() {
    return { success: true, history: soma.thermoHistory() };
  });
  ipcMain.handle('soma:thermoSystemInfo', async function() {
    return { success: true, info: soma.thermoSystemInfo() };
  });
  ipcMain.handle('soma:status', async function() {
    return { success: true, state: soma.getSOMAState() };
  });
  ipcMain.handle('soma:reflexLog', async function() {
    return soma.reflexLog(20);
  });
  ipcMain.handle('soma:reflexSetRule', async function(e, ruleId, enabled) {
    return soma.reflexSetRule(ruleId, enabled);
  });
  ipcMain.handle('soma:metabolismRunNow', async function() {
    return soma.metabolismRunNow();
  });
  ipcMain.handle('soma:activity', async function() {
    return soma.activityTouch();
  });
  ipcMain.handle('soma:inboxSensorStatus', async function() {
    return { success: true, status: soma.inboxSensorStatus ? soma.inboxSensorStatus() : null };
  });
  ipcMain.handle('soma:inboxSensorScanNow', async function() {
    return soma.inboxSensorScanNow ? soma.inboxSensorScanNow() : { success: false, error: '未实现' };
  });
  ipcMain.handle('soma:digestCleanup', async function() {
    try {
      var dir = path.join(app.getPath('userData'), '.anima');
      var now = Date.now();
      var cleaned = 0;
      if (fs.existsSync(dir)) {
        fs.readdirSync(dir).filter(function(f) { return f.endsWith('.log'); }).forEach(function(f) {
          var fp = path.join(dir, f);
          try { if (now - fs.statSync(fp).mtimeMs > 30 * 24 * 60 * 60 * 1000) { fs.unlinkSync(fp); cleaned++; } } catch (_) {}
        });
      }
      var cd = path.join(dir, 'conversations');
      if (fs.existsSync(cd)) {
        fs.readdirSync(cd).filter(function(f) { return f.endsWith('.json'); }).forEach(function(f) {
          var fp = path.join(cd, f);
          try { if (now - fs.statSync(fp).mtimeMs > 7 * 24 * 60 * 60 * 1000) { fs.unlinkSync(fp); cleaned++; } } catch (_) {}
        });
      }
      return { success: true, cleaned: cleaned };
    } catch (err) { return { success: false, error: err.message }; }
  });
})();

// ════════════════════════════════════════
// Legacy Memory Handlers (from original module)
// ════════════════════════════════════════

(function registerLegacyMemoryHandlers() {
  if (!modules.memory) return;
  var mem = modules.memory;

  ipcMain.handle('memory:summarize', async function(e, messages) {
    return { success: true, summary: mem.summarizeConversation(messages) };
  });
  ipcMain.handle('memory:saveLocal', async function(e, summary) {
    return mem.saveMemoryLocal(app.getPath('userData'), summary);
  });
  ipcMain.handle('memory:syncToNAS', async function(e, summary) {
    return await mem.syncMemoryToNAS(summary);
  });
  ipcMain.handle('memory:readLocal', async function() {
    return mem.readMemoryLocal(app.getPath('userData'));
  });
  ipcMain.handle('memory:readFromNAS', async function(e, dateStr) {
    return await mem.readMemoryFromNAS(dateStr);
  });
  ipcMain.handle('memory:autoSave', async function(e, messages) {
    try {
      var summary = mem.summarizeConversation(messages);
      if (!summary) return { success: true, skipped: true };
      var lr = mem.saveMemoryLocal(app.getPath('userData'), summary);
      var nr = await mem.syncMemoryToNAS(summary);
      return { success: true, summary: summary, localSaved: lr.success, nasSynced: nr.success, errors: [lr.error, nr.error].filter(Boolean) };
    } catch (e) { return { success: false, error: e.message }; }
  });
})();

// ════════════════════════════════════════
// AnimaLink IPC Handlers (missing from ipc/ modules)
// ════════════════════════════════════════

(function registerAnimaLinkHandlers() {
  if (!modules.animlink) return;

  ipcMain.handle('animlink:getNodes', async function() {
    return await modules.animlink.animlinkGetNodes();
  });
  ipcMain.handle('animlink:getTrust', async function() {
    return await modules.animlink.animlinkGetTrust();
  });
  ipcMain.handle('animlink:getTokens', async function() {
    return await modules.animlink.animlinkGetTokens();
  });
  ipcMain.handle('animlink:sendToken', async function(e, params) {
    return await modules.animlink.animlinkSendToken(params);
  });
  // 4.0：节点别名由配置提供（config.animlink.trustAlias），底座不内置具体节点映射
  ipcMain.handle('animlink:trustAlias', async function() {
    try {
      var c = loadConfig() || {};
      var a = (c.animlink && c.animlink.trustAlias) || {};
      return { success: true, alias: a };
    } catch (e) { return { success: false, alias: {}, error: e.message }; }
  });
})();

// ════════════════════════════════════════
// AnimaLink Auto-Registration
// ════════════════════════════════════════

function autoRegisterToAnimaLink() {
  try {
    // [RSI-v9/N21] 身份解析改为 config 权威优先（同 N1/N5）；注册表降为次选，不再覆盖权威 id
    var nodeId = null;
    var label = 'ANIMA AGENT Desktop';
    var did = null;

    try {
      if (fs.existsSync(CONFIG_FILE)) {
        var _cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
        nodeId = require('./src/modules/node_id').resolveNodeId(_cfg, null);
      }
    } catch (_) {}

    try {
      if (!nodeId && fs.existsSync(REGISTRY_FILE)) {
        var reg = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf-8'));
        var nodes = Object.values(reg.nodes || {});
        var registered = nodes.filter(function(n) { return n.registered_at; });
        if (registered.length > 0) {
          var latest = registered.sort(function(a, b) { return new Date(b.registered_at) - new Date(a.registered_at); })[0];
          nodeId = latest.node_id || latest.nodeId || null;
          label = latest.label || label;
        }
      }
    } catch (_) {}

    if (!nodeId) nodeId = 'anima-node-' + Date.now();

    try {
      if (fs.existsSync(DID_FILE)) {
        var security = require('./src/ipc/security');
        var doc = security.readDecryptedDID(DID_FILE);
        if (doc) did = doc.did;
      }
    } catch (_) {}

    if (!did) return;

    if (modules.animlink) {
      modules.animlink.animlinkRegisterNode({
        id: nodeId, label: label, did: did, status: 'active', platform: 'windows-electron'
      }).then(function(r) {
        if (r.success) console.log('✅ AnimaLink synced (via ' + r.via + ')');
        else console.log('⚠️ AnimaLink:', r.error);
      }).catch(function(e) {
        console.log('⚠️ AnimaLink unreachable');
      });
    }
  } catch (_) {}
}

// ════════════════════════════════════════
// Window
// ════════════════════════════════════════

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200, height: 820, minWidth: 900, minHeight: 640,
    title: APP_NAME,
    backgroundColor: '#0a0e1a',
    show: false,
    frame: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  mainWindow.loadFile('src/pages/welcome/welcome.html');

  // Handle external links: open in system browser
  mainWindow.webContents.setWindowOpenHandler(function({ url }) {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  // Also intercept navigation to external URLs
  mainWindow.webContents.on('will-navigate', function(event, url) {
    if (!url.startsWith('file://')) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });

  mainWindow.once('ready-to-show', function() {
    mainWindow.show();
  });

  if (process.argv.includes('--dev')) {
    mainWindow.webContents.openDevTools();
  }

  mainWindow.on('closed', function() {
    mainWindow = null;
  });
}

app.whenReady().then(function() {
  ensureAnimaDir();
  createWindow();

  // Start SOMA
  if (modules.soma && modules.soma.initSOMA) {
    modules.soma.initSOMA(path.join(app.getPath('userData'), '.anima'), modules.animlink, loadConfig, saveConfig);
  }

  setTimeout(autoRegisterToAnimaLink, 3000);

  app.on('activate', function() {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', function() {
  if (process.platform !== 'darwin') app.quit();
});
