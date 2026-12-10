/**
 * Identity IPC Module — Node registration, registry management
 */

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const security = require('./security');

function init(ipcMain, app, animlink) {
  var ANIMA_DIR = path.join(app.getPath('userData'), '.anima');
  var DID_FILE = path.join(ANIMA_DIR, 'did_private_key.json');
  var REGISTRY_FILE = path.join(ANIMA_DIR, 'node_registry.json');
  var CONFIG_FILE = path.join(ANIMA_DIR, 'config.json');
  var ATTESTATION_FILE = path.join(ANIMA_DIR, 'attestation.json');

  function ensureDir() {
    if (!fs.existsSync(ANIMA_DIR)) fs.mkdirSync(ANIMA_DIR, { recursive: true });
  }

  function loadConfig() {
    try { if (fs.existsSync(CONFIG_FILE)) return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8')); }
    catch (e) {} return {};
  }

  function saveConfig(cfg) {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf-8');
  }

  // ── Identity Registration ──
  ipcMain.handle('identity:register', async function(event, label) {
    try {
      ensureDir();
      if (!fs.existsSync(DID_FILE)) return { success: false, error: '请先生成 DID' };
      var doc = security.readDecryptedDID(DID_FILE);
      if (!doc) return { success: false, error: '无法读取 DID' };

      var payload = {
        did: doc.did,
        public_key_hex: doc.publicKeyHex,
        label: label || 'ANIMA AGENT 节点',
        registered_at: new Date().toISOString(),
        node_type: 'distilled',
        package_ref: 'ANIMA_AGENT_4.0',
        attestations: doc.attestations || [],
        trust_seed: (doc.attestations && doc.attestations.length > 0) ? 0.5 : 0.0,
        status: 'active'
      };

      var registry = { nodes: {} };
      if (fs.existsSync(REGISTRY_FILE)) {
        try { registry = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf-8')); } catch (e) {}
      }

      // [RSI-v8/N1] 身份复用优先：已注册且已有权威 nodeId 时复用，不再新生成
      // 修复前：每次 identity:register 都生成新 id 并回写 config.nodeId，
      // 会把身份归正（配置里的权威 nodeId）回滚掉 —— 一机多号的产生机制。
      var configPre = loadConfig();
      var authId = (configPre && typeof configPre.nodeId === 'string' && configPre.nodeId) ? configPre.nodeId :
                   ((configPre && configPre.meshNodeId) ? configPre.meshNodeId : '');
      var reuseNodeId = !!(configPre && configPre.registered && authId);
      var nodeId = reuseNodeId ? authId : ('anima-node-' + Date.now());
      registry.nodes[nodeId] = Object.assign({ node_id: nodeId }, payload, { last_seen: new Date().toISOString() });
      registry.schema = 'anima-link-registry-v1';
      registry.updated_at = new Date().toISOString();
      fs.writeFileSync(REGISTRY_FILE, JSON.stringify(registry, null, 2), 'utf-8');

      var config = loadConfig();
      config.registered = true;
      config.nodeId = nodeId;
      if (reuseNodeId) {
        config.nodeIdReusedAt = new Date().toISOString();
        config.nodeIdReuse = { by: 'RSI-v8/N1', reason: 'identity:register 复用权威 nodeId，防止身份回滚' };
      } else {
        config.registeredAt = payload.registered_at;
      }
      saveConfig(config);

      // Update DID label
      doc.label = label || 'ANIMA AGENT 节点';
      security.writeEncryptedDID(DID_FILE, doc);

      // AnimaLink registration
      var alResult = null;
      try {
        alResult = await animlink.animlinkRegisterNode({
          id: nodeId, label: payload.label, did: doc.did,
          status: 'active', platform: 'windows-electron',
          registered_at: payload.registered_at, trust_seed: payload.trust_seed
        });
      } catch (e) {}

      return {
        success: true, nodeId: nodeId, did: doc.did, label: payload.label,
        trustSeed: payload.trust_seed, registeredAt: payload.registered_at,
        animlink: alResult
      };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ── Identity Status ──
  ipcMain.handle('identity:status', async function() {
    try {
      var registry = { nodes: {} };
      if (fs.existsSync(REGISTRY_FILE)) {
        try { registry = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf-8')); } catch (e) {}
      }
      var doc = null;
      if (fs.existsSync(DID_FILE)) {
        doc = security.readDecryptedDID(DID_FILE);
      }
      var config = loadConfig();
      var nodeIds = Object.keys(registry.nodes);
      var active = nodeIds.length > 0 ? registry.nodes[nodeIds[nodeIds.length - 1]] : null;

      return {
        registered: config.registered || false,
        nodeId: active ? active.node_id : null,
        did: doc ? doc.did : null,
        didCreated: doc ? doc.created : null,
        label: active ? active.label : null,
        trustSeed: active ? active.trust_seed : 0,
        attestationCount: doc && doc.attestations ? doc.attestations.length : 0,
        registeredAt: config.registeredAt || null
      };
    } catch (err) {
      return { error: err.message };
    }
  });
}

module.exports = { init };
