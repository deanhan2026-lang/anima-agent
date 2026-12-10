/**
 * Memory IPC Module — Memory Center (reads from memory/ + conversations/)
 */

const path = require('path');
const fs = require('fs');
const memoryRetrieval = require('../modules/memory_retrieval');

function init(ipcMain, app) {
  var ANIMA_DIR = path.join(app.getPath('userData'), '.anima');
  var MEMORY_DIR = path.join(ANIMA_DIR, 'memory');
  var CONV_DIR = path.join(ANIMA_DIR, 'conversations');

  function ensureDir(d) { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); }

  function readConvAsMemory() {
    ensureDir(CONV_DIR);
    var entries = [];
    try {
      var files = fs.readdirSync(CONV_DIR).filter(function(f) { return f.endsWith('.json'); }).sort().reverse();
      for (var i = 0; i < files.length; i++) {
        try {
          var raw = fs.readFileSync(path.join(CONV_DIR, files[i]), 'utf-8');
          var conv = JSON.parse(raw);
          if (!conv.messages || !conv.messages.length) continue;
          var firstUser = '';
          for (var j = 0; j < conv.messages.length; j++) {
            if (conv.messages[j].role === 'user') { firstUser = conv.messages[j].content.substring(0, 100); break; }
          }
          entries.push({
            id: conv.id,
            file: conv.id + '.json',
            source: 'conversation',
            date: conv.updatedAt || conv.id,
            summary: firstUser || (conv.title || '对话'),
            title: conv.title,
            messageCount: conv.messages.length,
            keywords: []
          });
        } catch (_) {}
      }
    } catch (_) {}
    return entries;
  }

  function readMemoryFiles() {
    var entries = [];
    try {
      ensureDir(MEMORY_DIR);
      var files = fs.readdirSync(MEMORY_DIR).filter(function(f) { return f.endsWith('.json'); }).sort().reverse();
      for (var i = 0; i < files.length; i++) {
        try {
          var d = JSON.parse(fs.readFileSync(path.join(MEMORY_DIR, files[i]), 'utf-8'));
          d.file = files[i];
          d.source = 'memory';
          entries.push(d);
        } catch (_) {}
      }
    } catch (_) {}
    return entries;
  }

  ipcMain.handle('memory:list', async function() {
    try {
      var memEntries = readMemoryFiles();
      var convEntries = readConvAsMemory();
      var seen = {};
      var all = [];
      memEntries.forEach(function(e) { seen[e.id || e.file] = true; all.push(e); });
      convEntries.forEach(function(e) {
        if (!seen[e.id]) { seen[e.id] = true; all.push(e); }
      });
      all.sort(function(a, b) {
        return ((b.date || b.updatedAt || '')).localeCompare((a.date || a.updatedAt || ''));
      });
      return { success: true, entries: all };
    } catch (err) { return { success: true, entries: [] }; }
  });

  ipcMain.handle('memory:get', async function(event, dateStr) {
    try {
      var fp = path.join(MEMORY_DIR, dateStr + '.json');
      if (fs.existsSync(fp)) return { success: true, entry: JSON.parse(fs.readFileSync(fp, 'utf-8')) };
      var cfp = path.join(CONV_DIR, dateStr + '.json');
      if (fs.existsSync(cfp)) {
        var conv = JSON.parse(fs.readFileSync(cfp, 'utf-8'));
        return { success: true, entry: { id: conv.id, title: conv.title, messages: conv.messages, source: 'conversation' } };
      }
      return { success: false, error: 'Not found' };
    } catch (err) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('memory:search', async function(event, query) {
    try {
      if (!query) return { success: true, results: [] };
      // 用相关性评分检索（多源）
      var r = await memoryRetrieval.retrieveMemories(query, { dir: ANIMA_DIR, limit: 30, minScore: 1 });
      if (!r.success) throw new Error(r.error);
      // 附带原始 JSON 条目，供记忆中心详情展示
      var results = r.entries.map(function(e) {
        return {
          id: e.id, date: e.date, source: e.source, title: e.title,
          summary: e.summary, score: e.score
        };
      });
      return { success: true, results: results };
    } catch (err) { return { success: true, results: [] }; }
  });

  // Legacy memory handlers (for chat auto-save)
  var memoryModule;
  try { memoryModule = require('./memory'); } catch(e) { memoryModule = null; }

  if (memoryModule) {
    // Wrap in ipc handlers only if the legacy module is available
    var legacyHandlers = ['memory:summarize', 'memory:saveLocal', 'memory:syncToNAS',
      'memory:readLocal', 'memory:readFromNAS', 'memory:autoSave'];

    // We'll just let main.js register the legacy handlers from the original memory module
    console.log('[Memory] Legacy memory handlers available from original module');
  }
}

module.exports = { init };
