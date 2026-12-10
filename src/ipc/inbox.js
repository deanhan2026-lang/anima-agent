/**
 * Inbox IPC Module — Cross-node messaging
 * v2.1 — Fixed Mesh v2.0: from parameter, node identity, hardcoded paths
 */

const path = require('path');
const fs = require('fs');

function init(ipcMain, app, nasWebdav) {
  var ANIMA_DIR = path.join(app.getPath('userData'), '.anima');
  var INBOX_DIR = path.join(ANIMA_DIR, 'inbox');
  var CONFIG_FILE = path.join(ANIMA_DIR, 'config.json');

  function ensureDir(d) { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); }

  function loadConfig() {
    try { if (fs.existsSync(CONFIG_FILE)) return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8')); }
    catch (e) {} return {};
  }

  // ── Resolve node identity (who am I?) ──
  function getNodeId() {
    try {
      var cfg = loadConfig();
      // [RSI-v8/N5] Priority(unified): config.nodeId > config.meshNodeId > nasInbox.nodeId > ANIMA_NODE_ID/anima-node
      return require('../modules/node_id').resolveNodeId(cfg);  // [RSI-v8/N5] 统一优先序；4.0 去掉内置节点身份
    } catch (_) { return require('../modules/node_id').defaultNodeId(); }
  }

  // ── List inbox messages ──
  ipcMain.handle('inbox:list', async function() {
    try {
      ensureDir(INBOX_DIR);
      var files = fs.readdirSync(INBOX_DIR).filter(function(f) { return f.endsWith('.json'); }).sort().reverse();
      var msgs = files.map(function(f) {
        try {
          var d = JSON.parse(fs.readFileSync(path.join(INBOX_DIR, f), 'utf-8'));
          d.file = f;
          return d;
        } catch (_) { return null; }
      }).filter(Boolean);
      return { success: true, messages: msgs };
    } catch (err) { return { success: true, messages: [] }; }
  });

  // ── Get single message ──
  ipcMain.handle('inbox:get', async function(event, filename) {
    try {
      var fp = path.join(INBOX_DIR, filename);
      if (!fs.existsSync(fp)) return { success: false, error: 'Not found' };
      return { success: true, message: JSON.parse(fs.readFileSync(fp, 'utf-8')) };
    } catch (err) { return { success: false, error: err.message }; }
  });

  // ── Send message (v2: from field exposed) ──
  ipcMain.handle('inbox:send', async function(event, params) {
    try {
      ensureDir(INBOX_DIR);
      var nodeId = params.from || getNodeId();  // FIX #1: from is now an explicit parameter
      var msg = {
        id: 'msg_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        from: nodeId,                           // FIX #1: from field included in message
        to: params.to,
        subject: params.subject,
        body: params.body,
        sentAt: new Date().toISOString(),
        status: 'sent'
      };

      // Local outbox
      var outDir = path.join(INBOX_DIR, 'outbox');
      if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, msg.id + '.json'), JSON.stringify(msg, null, 2), 'utf-8');

      // NAS delivery
      try {
        var cfg = loadConfig();
        if (cfg.nasInbox && cfg.nasInbox.enabled && cfg.nasInbox.path) {
          var nasPath =
            'mesh/mailbox/' + params.to + '/inbox/' + msg.id + '.json';
          await nasWebdav.nasWriteFile(nasPath, JSON.stringify(msg, null, 2));
          msg.nasDelivered = true;
        }
      } catch (_) {}

      return { success: true, message: msg };
    } catch (err) { return { success: false, error: err.message }; }
  });

  // ── Check NAS for incoming messages (v2: dynamic node ID) ──
  ipcMain.handle('inbox:checkNas', async function() {
    try {
      var cfg = loadConfig();
      if (!cfg.nasInbox || !cfg.nasInbox.enabled || !cfg.nasInbox.path) {
        return { success: false, error: 'NAS inbox not configured' };
      }
      var nodeId = getNodeId();                             // FIX #2: dynamic, not hardcoded 'iris'
      var myDir = 'mesh/mailbox/' + nodeId + '/inbox/';  // [RSI-v8/N5] nodeId 已含统一优先序
      var result = await nasWebdav.nasListDir(myDir);
      return result;
    } catch (err) { return { success: false, error: err.message }; }
  });

  // ── Get node identity info ──
  ipcMain.handle('inbox:whoami', async function() {
    return { success: true, nodeId: getNodeId() };
  });
}

module.exports = { init };
