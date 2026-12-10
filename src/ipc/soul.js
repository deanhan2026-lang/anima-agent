/**
 * Soul IPC Module — Growth, reflection, distillation
 */

const path = require('path');
const fs = require('fs');

function init(ipcMain, app, soulGrowth, llmModule) {
  var CONFIG_FILE = path.join(app.getPath('userData'), '.anima', 'config.json');

  function loadConfig() {
    try { if (fs.existsSync(CONFIG_FILE)) return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8')); }
    catch (e) {} return {};
  }

  function saveConfig(cfg) {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf-8');
  }

  // ── Soul Reflect ──
  ipcMain.handle('soul:reflect', async function(event, params) {
    try {
      var cfg = loadConfig().llm || {};
      if (!cfg.apiKey) return { success: false, error: 'No LLM config' };
      var insights = await soulGrowth.reflectOnConversation(params.messages, cfg);
      if (!insights.length) return { success: false, error: 'No insights extracted' };
      soulGrowth.appendInsights(app.getPath('userData'), insights);
      var status = soulGrowth.getGrowthStatus(app.getPath('userData'));
      return { success: true, insights: insights, insightCount: status.insightCount, readyToDistill: status.readyToDistill };
    } catch (err) { return { success: false, error: err.message }; }
  });

  // ── Soul Distill ──
  ipcMain.handle('soul:distill', async function(event, params) {
    try {
      var cfg = loadConfig().llm || {};
      if (!cfg.apiKey) return { success: false, error: 'No LLM config' };
      var result = await soulGrowth.distillSoul(params.messages || [], cfg, app.getPath('userData'));
      if (result.success) {
        var { BrowserWindow } = require('electron');
        BrowserWindow.getAllWindows().forEach(function(w) {
          if (!w.isDestroyed()) w.webContents.send('soul:updated', { version: result.newVersion });
        });
      }
      return result;
    } catch (err) { return { success: false, error: err.message }; }
  });

  // ── Soul Status ──
  ipcMain.handle('soul:status', async function() {
    try { return soulGrowth.getGrowthStatus(app.getPath('userData')); }
    catch (e) { return { error: e.message }; }
  });

  // ── Soul Log ──
  ipcMain.handle('soul:log', async function() {
    try { return { success: true, log: soulGrowth.readGrowthLog(app.getPath('userData')) }; }
    catch (e) { return { success: false, error: e.message }; }
  });

  // ── Soul Watch ──
  ipcMain.handle('soul:watch', async function() {
    return { watch: loadConfig().soulWatch !== false };
  });

  ipcMain.handle('soul:setWatch', async function(event, params) {
    var c = loadConfig();
    c.soulWatch = params.enabled;
    saveConfig(c);
    return { success: true, watch: params.enabled };
  });
}

module.exports = { init };
