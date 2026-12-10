/**
 * Storage IPC Module — Conversations, Tasks, Settings
 */

const path = require('path');
const fs = require('fs');

function init(ipcMain, app) {
  var ANIMA_DIR = path.join(app.getPath('userData'), '.anima');
  var CONV_DIR = path.join(ANIMA_DIR, 'conversations');
  var TASKS_FILE = path.join(ANIMA_DIR, 'tasks.json');
  var CONFIG_FILE = path.join(ANIMA_DIR, 'config.json');

  function ensureDir(d) { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); }

  function loadConfig() {
    try { if (fs.existsSync(CONFIG_FILE)) return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8')); }
    catch (e) {} return {};
  }
  function saveConfig(cfg) { fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf-8'); }

  // ════════════════════════════════════════
  // CONVERSATIONS
  // ════════════════════════════════════════
  ipcMain.handle('conversation:save', async function(event, params) {
    try {
      ensureDir(CONV_DIR);
      fs.writeFileSync(path.join(CONV_DIR, params.id + '.json'), JSON.stringify({
        id: params.id,
        title: params.title,
        messages: params.messages,
        updatedAt: new Date().toISOString()
      }, null, 2), 'utf-8');
      return { success: true };
    } catch (e) { return { success: false, error: e.message }; }
  });

  ipcMain.handle('conversation:load', async function(event, id) {
    try {
      ensureDir(CONV_DIR);
      return { success: true, conversation: JSON.parse(fs.readFileSync(path.join(CONV_DIR, id + '.json'), 'utf-8')) };
    } catch (e) { return { success: false, error: e.message }; }
  });

  ipcMain.handle('conversation:list', async function() {
    try {
      ensureDir(CONV_DIR);
      var files = fs.readdirSync(CONV_DIR).filter(function(f) { return f.endsWith('.json'); });
      var convs = files.map(function(f) {
        try {
          var c = JSON.parse(fs.readFileSync(path.join(CONV_DIR, f), 'utf-8'));
          return { id: c.id, title: c.title, updatedAt: c.updatedAt };
        } catch (_) { return null; }
      }).filter(Boolean).sort(function(a, b) {
        return (b.updatedAt || '').localeCompare(a.updatedAt || '');
      });
      return { success: true, conversations: convs };
    } catch (e) { return { success: true, conversations: [] }; }
  });

  ipcMain.handle('conversation:delete', async function(event, id) {
    try {
      var fp = path.join(CONV_DIR, id + '.json');
      if (fs.existsSync(fp)) fs.unlinkSync(fp);
      return { success: true };
    } catch (e) { return { success: false, error: e.message }; }
  });

  ipcMain.handle('conversation:clearAll', async function() {
    try {
      ensureDir(CONV_DIR);
      var files = fs.readdirSync(CONV_DIR).filter(function(f) { return f.endsWith('.json'); });
      files.forEach(function(f) { try { fs.unlinkSync(path.join(CONV_DIR, f)); } catch (_) {} });
      return { success: true, deleted: files.length };
    } catch (e) { return { success: false, error: e.message }; }
  });

  // ════════════════════════════════════════
  // TASKS
  // ════════════════════════════════════════
  function loadTasks() {
    try { if (fs.existsSync(TASKS_FILE)) return JSON.parse(fs.readFileSync(TASKS_FILE, 'utf-8')); }
    catch (_) {} return { tasks: [] };
  }
  function saveTasks(d) { ensureDir(ANIMA_DIR); fs.writeFileSync(TASKS_FILE, JSON.stringify(d, null, 2), 'utf-8'); }

  ipcMain.handle('task:list', async function() {
    var d = loadTasks();
    return { success: true, tasks: d.tasks };
  });

  ipcMain.handle('task:create', async function(event, params) {
    var d = loadTasks();
    d.tasks.push({
      id: 't_' + Date.now(),
      title: params.title,
      description: params.description || '',
      priority: params.priority || 'medium',
      due: params.due || null,
      status: 'pending',
      createdAt: new Date().toISOString(),
      completedAt: null
    });
    saveTasks(d);
    return { success: true, tasks: d.tasks };
  });

  ipcMain.handle('task:update', async function(event, params) {
    var d = loadTasks();
    var idx = d.tasks.findIndex(function(t) { return t.id === params.id; });
    if (idx < 0) return { success: false, error: 'Task not found' };
    Object.assign(d.tasks[idx], params.updates);
    if (params.updates.status === 'completed' && !d.tasks[idx].completedAt) {
      d.tasks[idx].completedAt = new Date().toISOString();
    }
    saveTasks(d);
    return { success: true, tasks: d.tasks };
  });

  ipcMain.handle('task:delete', async function(event, id) {
    var d = loadTasks();
    d.tasks = d.tasks.filter(function(t) { return t.id !== id; });
    saveTasks(d);
    return { success: true, tasks: d.tasks };
  });

  // ════════════════════════════════════════
  // SETTINGS
  // ════════════════════════════════════════
  ipcMain.handle('settings:get', async function() {
    try { return { success: true, config: loadConfig() }; }
    catch (e) { return { success: false, error: e.message }; }
  });

  ipcMain.handle('settings:save', async function(event, cfg) {
    try { saveConfig(cfg); return { success: true }; }
    catch (e) { return { success: false, error: e.message }; }
  });

  ipcMain.handle('settings:reset', async function() {
    try {
      if (fs.existsSync(CONFIG_FILE)) fs.unlinkSync(CONFIG_FILE);
      return { success: true };
    } catch (e) { return { success: false, error: e.message }; }
  });
}

module.exports = { init };
