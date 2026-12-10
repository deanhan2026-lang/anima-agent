/**
 * Persona IPC Module — Load, select, extract soul
 */

const path = require('path');
const fs = require('fs');
const { execSync } = require('child_process');

function init(ipcMain, app) {
  var ANIMA_DIR = path.join(app.getPath('userData'), '.anima');
  var PERSONA_DIR = path.join(ANIMA_DIR, 'persona');
  var CONFIG_FILE = path.join(ANIMA_DIR, 'config.json');

  function loadConfig() {
    try { if (fs.existsSync(CONFIG_FILE)) return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8')); }
    catch (e) {} return {};
  }
  function saveConfig(cfg) {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf-8');
  }

  /**
   * Extract SOUL.md from a persona package
   */
  function extractSoul(targetPath) {
    var soulPaths = ['SOUL.md', 'SOUL.distilled.md', 'persona/SOUL.distilled.md'];
    for (var i = 0; i < soulPaths.length; i++) {
      try {
        var soul = execSync('tar -xzf "' + targetPath + '" -O ' + soulPaths[i] + ' 2>nul', {
          encoding: 'utf-8', timeout: 5000, windowsHide: true
        }).trim();
        if (soul && soul.length > 20) {
          fs.writeFileSync(path.join(PERSONA_DIR, '.soul.txt'), soul, 'utf-8');
          return soul;
        }
      } catch (_) {}
    }
    return null;
  }

  // ── Select Persona File ──
  ipcMain.handle('persona:select', async function() {
    var { dialog, BrowserWindow } = require('electron');
    var win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
    var result = await dialog.showOpenDialog(win, {
      title: '选择 ANIMA AGENT 人格包',
      filters: [{ name: '人格包', extensions: ['tar.gz', 'gz', 'tar', 'lingpkg'] }],
      properties: ['openFile']
    });
    if (result.canceled || result.filePaths.length === 0) return { success: false, canceled: true };
    return { success: true, filePath: result.filePaths[0] };
  });

  // ── Load Persona ──
  ipcMain.handle('persona:load', async function(event, filePath) {
    try {
      if (!fs.existsSync(ANIMA_DIR)) fs.mkdirSync(ANIMA_DIR, { recursive: true });
      if (!fs.existsSync(PERSONA_DIR)) fs.mkdirSync(PERSONA_DIR, { recursive: true });

      var fileName = path.basename(filePath);
      var stats = fs.statSync(filePath);

      // Check if gzip
      var isGzip = false;
      try {
        var fd = fs.openSync(filePath, 'r');
        var header = Buffer.alloc(512);
        fs.readSync(fd, header, 0, 512, 0);
        isGzip = header[0] === 0x1f && header[1] === 0x8b;
        fs.closeSync(fd);
      } catch (_) {}

      var config = loadConfig();
      config.persona = {
        filePath: filePath,
        loadedAt: new Date().toISOString(),
        packageName: fileName,
        isGzip: isGzip,
        type: isGzip ? 'distilled' : 'unknown'
      };
      saveConfig(config);

      // Copy to persona dir
      var targetPath = path.join(PERSONA_DIR, fileName);
      try { fs.copyFileSync(filePath, targetPath); } catch (_) {}

      // Pre-extract SOUL
      extractSoul(targetPath);

      return {
        success: true,
        packageName: fileName,
        type: isGzip ? 'distilled' : 'unknown',
        message: isGzip ? '✅ 人格包已加载' : '⚠️ 文件格式不是标准的 gzip 压缩人格包'
      };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ── Persona Status ──
  ipcMain.handle('persona:status', async function() {
    try {
      var c = loadConfig();
      return { loaded: !!c.persona, persona: c.persona || null };
    } catch (e) {
      return { loaded: false, error: e.message };
    }
  });

  // ── Get System Prompt from Soul ──
  ipcMain.handle('persona:getSystemPrompt', async function() {
    try {
      var c = loadConfig();
      if (!c.persona || !c.persona.filePath) return { success: false, error: '未加载人格包' };

      var fp = c.persona.filePath;
      if (!fs.existsSync(fp)) fp = path.join(PERSONA_DIR, c.persona.packageName || '');
      if (!fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
        // 旧路径失效 → 回退包内默认人格（便携版换机场景）
        var bundled = path.join(__dirname, '..', 'assets', 'bundled-soul.tar.gz');
        if (!fs.existsSync(bundled)) bundled = path.join(__dirname, '..', '..', 'src', 'assets', 'bundled-soul.tar.gz');
        if (fs.existsSync(bundled)) fp = bundled;
      }
      if (!fs.existsSync(fp)) return { success: false, error: '人格包文件不存在' };

      var soul = extractSoul(fp);
      if (!soul) return { success: false, error: '人格包中未找到 SOUL.md' };

      return { success: true, systemPrompt: soul };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ── Load Default Persona ──
  ipcMain.handle('persona:loadDefault', async function() {
    try {
      var bundledPath = path.join(__dirname, '..', 'assets', 'bundled-soul.tar.gz');
      if (!fs.existsSync(bundledPath)) {
        // Also check from main.js perspective
        bundledPath = path.join(__dirname, '..', '..', 'src', 'assets', 'bundled-soul.tar.gz');
      }
      if (!fs.existsSync(bundledPath)) return { success: false, error: '默认人格包未找到', notFound: true };

      var config = loadConfig();
      config.persona = {
        filePath: bundledPath,
        name: 'ANIMA AGENT 默认人格',
        loadedAt: new Date().toISOString()
      };
      saveConfig(config);
      return { success: true, name: 'ANIMA AGENT 默认人格', filePath: bundledPath };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });
}

module.exports = { init };
