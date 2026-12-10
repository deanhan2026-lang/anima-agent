/**
 * DID IPC Module — Identity generation, encryption, carbon binding
 */

const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const security = require('./security');

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'; // scan-allow:APIKEY_LONG_HEX32_IN_QUOTE base58 字母表，非凭据

function encodeBase58(buf) {
  var carry, digits = [0];
  for (var i = 0; i < buf.length; i++) {
    carry = buf[i];
    for (var j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry) { digits.push(carry % 58); carry = (carry / 58) | 0; }
  }
  for (var i = 0; buf[i] === 0 && i < buf.length - 1; i++) digits.push(0);
  return digits.reverse().map(function(d) { return ALPHABET[d]; }).join('');
}

function init(ipcMain, app) {
  var ANIMA_DIR = path.join(app.getPath('userData'), '.anima');
  var DID_FILE = path.join(ANIMA_DIR, 'did_private_key.json');

  function ensureDir() {
    if (!fs.existsSync(ANIMA_DIR)) fs.mkdirSync(ANIMA_DIR, { recursive: true });
  }

  // ── Generate DID (writes encrypted private key) ──
  ipcMain.handle('did:generate', async function() {
    try {
      ensureDir();
      var keypair = crypto.generateKeyPairSync('ed25519', {
        publicKeyEncoding: { type: 'spki', format: 'der' },
        privateKeyEncoding: { type: 'pkcs8', format: 'der' }
      });
      var rawPubkey = keypair.publicKey.slice(-32);
      var did = 'did:key:z' + encodeBase58(rawPubkey);
      var doc = {
        did: did,
        publicKeyHex: rawPubkey.toString('hex'),
        privateKeyHex: keypair.privateKey.toString('hex'),
        created: new Date().toISOString(),
        method: 'ed25519',
        label: '',
        attestations: []
      };
      // Write with encryption
      security.writeEncryptedDID(DID_FILE, doc);
      return {
        success: true,
        did: did,
        publicKeyHex: doc.publicKeyHex,
        created: doc.created,
        warning: '🔒 DID 私钥已加密存储'
      };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ── DID Status (reads encrypted) ──
  ipcMain.handle('did:status', async function() {
    try {
      if (!fs.existsSync(DID_FILE)) return { exists: false };
      var doc = security.readDecryptedDID(DID_FILE);
      if (!doc) return { exists: false, error: '无法解密 DID 私钥（机器环境已变更）' };
      return {
        exists: true,
        did: doc.did,
        publicKeyHex: doc.publicKeyHex,
        created: doc.created,
        label: doc.label,
        attestations: doc.attestations || [],
        encrypted: true
      };
    } catch (err) {
      return { exists: false, error: err.message };
    }
  });

  // ── Carbon Binding ──
  ipcMain.handle('carbon:bind', async function(event, wechatOpenId) {
    try {
      ensureDir();
      if (!fs.existsSync(DID_FILE)) return { success: false, error: '请先生成 DID' };
      var doc = security.readDecryptedDID(DID_FILE);
      if (!doc) return { success: false, error: '无法读取 DID' };
      var guardianHash = crypto.createHash('sha256').update(wechatOpenId).digest('hex');
      var privateKeyObj = crypto.createPrivateKey({
        key: Buffer.from(doc.privateKeyHex, 'hex'),
        format: 'der',
        type: 'pkcs8'
      });
      var message = Buffer.from(doc.did, 'utf-8');
      var signature = crypto.sign(null, message, privateKeyObj);
      var att = {
        id: 'att_' + crypto.randomUUID(),
        guardian_type: 'wechat',
        guardian_hash: 'sha256:' + guardianHash,
        bound_at: new Date().toISOString(),
        signature: signature.toString('hex'),
        level: 'owner'
      };
      if (!doc.attestations) doc.attestations = [];
      doc.attestations.push(att);
      // Re-encrypt on write
      security.writeEncryptedDID(DID_FILE, doc);
      return {
        success: true,
        attestation: att,
        trustSeed: 0.5,
        message: '✅ 碳基绑定成功！信任分种子：0.5'
      };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });
}

module.exports = { init };
