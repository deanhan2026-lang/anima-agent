/**
 * Security utilities for ANIMA AGENT
 * DID key encryption, credential management, code sandboxing
 */

const crypto = require('crypto');
const os = require('os');
const path = require('path');
const fs = require('fs');

// ── DID Private Key Encryption ──

/**
 * 便携 key 文件候选位置（随数据包移动，换机可解密）
 * - 便携版: <app>/resources/app/src/ipc → ../../data/.anima/.portable_key = resources/data/.anima
 * - dev 版:  <app>/src/ipc → ../../../data/.anima/.portable_key = project/data/.anima
 */
function findPortableKeyFile() {
  var candidates = [
    path.join(__dirname, '..', '..', 'data', '.anima', '.portable_key'),
    path.join(__dirname, '..', '..', '..', 'data', '.anima', '.portable_key'),
    path.join(__dirname, '..', '..', '..', '..', 'data', '.anima', '.portable_key')
  ];
  for (var i = 0; i < candidates.length; i++) {
    try { if (fs.existsSync(candidates[i])) return candidates[i]; } catch (_) {}
  }
  return null;
}

/**
 * 派生机器本地密钥：优先便携 key（跨机器可用），回退机器特征（兼容旧数据）
 */
function deriveMachineKey() {
  // 1. 便携 key：随数据包移动，任何机器可解密（U 盘便携场景）
  var pkFile = findPortableKeyFile();
  if (pkFile) {
    try {
      var hex = fs.readFileSync(pkFile, 'utf-8').trim();
      if (/^[0-9a-fA-F]{64}$/.test(hex)) return Buffer.from(hex, 'hex');
    } catch (_) {}
  }
  // 2. 回退：机器特征派生（旧数据兼容）
  var seed = os.hostname() + '::' + (os.userInfo ? os.userInfo().username : 'default') + '::anima-stellar-2026';
  return crypto.scryptSync(seed, 'anima-key-salt-v1', 32);
}

/**
 * Encrypt private key hex for storage.
 * @param {string} plaintextHex - Private key in hex
 * @returns {string} JSON string with {iv, tag, encrypted, kdf}
 */
function encryptPrivateKey(plaintextHex) {
  var key = deriveMachineKey();
  var iv = crypto.randomBytes(16);
  var cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  var encrypted = Buffer.concat([cipher.update(plaintextHex, 'utf-8'), cipher.final()]);
  var tag = cipher.getAuthTag();
  return JSON.stringify({
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    encrypted: encrypted.toString('hex'),
    kdf: 'scrypt-v1'
  });
}

/**
 * Decrypt private key hex from storage.
 * @param {string} encryptedJson - JSON string from encryptPrivateKey
 * @returns {string} Decrypted private key hex
 */
function decryptPrivateKey(encryptedJson) {
  var data = JSON.parse(encryptedJson);
  if (data.kdf !== 'scrypt-v1') throw new Error('Unsupported KDF: ' + data.kdf);
  var key = deriveMachineKey();
  var decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(data.iv, 'hex'));
  decipher.setAuthTag(Buffer.from(data.tag, 'hex'));
  var decrypted = Buffer.concat([decipher.update(Buffer.from(data.encrypted, 'hex')), decipher.final()]);
  return decrypted.toString('utf-8');
}

/**
 * Read and decrypt DID document from file.
 * @param {string} didFile - Path to did_private_key.json
 * @returns {object|null} DID document with decrypted privateKeyHex, or null
 */
function readDecryptedDID(didFile) {
  if (!fs.existsSync(didFile)) return null;
  try {
    var raw = JSON.parse(fs.readFileSync(didFile, 'utf-8'));
    if (raw.encrypted) {
      // New encrypted format
      raw.privateKeyHex = decryptPrivateKey(raw.encrypted);
      delete raw.encrypted;
    } else if (raw.privateKeyHex && raw.privateKeyHex.length > 64) {
      // Legacy plaintext format — migrate on read
      var migrated = migrateLegacyDID(didFile, raw);
      raw.privateKeyHex = migrated.privateKeyHex;
    }
    // If no encryption, it's legacy plaintext; encrypt on next write
    return raw;
  } catch (err) {
    console.error('[Security] DID read error:', err.message);
    return null;
  }
}

/**
 * Write DID document with encrypted private key.
 * @param {string} didFile - Path to did_private_key.json
 * @param {object} doc - DID document with privateKeyHex
 */
function writeEncryptedDID(didFile, doc) {
  var encrypted = encryptPrivateKey(doc.privateKeyHex);
  var out = {
    did: doc.did,
    publicKeyHex: doc.publicKeyHex,
    encrypted: encrypted,
    created: doc.created,
    method: doc.method || 'ed25519',
    label: doc.label || '',
    attestations: doc.attestations || []
  };
  fs.writeFileSync(didFile, JSON.stringify(out, null, 2), 'utf-8');
}

/**
 * Migrate a legacy plaintext DID file to encrypted format in-place.
 */
function migrateLegacyDID(didFile, doc) {
  writeEncryptedDID(didFile, doc);
  console.log('[Security] Migrated DID key to encrypted storage');
  return doc;
}

// ── NAS Credential Management ──

function getNASCredentials(config) {
  // 4.0：底座不内置任何 NAS 账号口令；只从配置或环境变量读取，缺失即抛错（不静默降级）。
  var auth = (config && config.nasAuth) || {};
  var username = process.env.ANIMA_NAS_USER || auth.username || '';
  var password = process.env.ANIMA_NAS_PASS || auth.password || '';
  if (!username || !password) {
    throw new Error('NAS credentials missing — set nasAuth in .anima/config.json or ANIMA_NAS_USER/ANIMA_NAS_PASS');
  }
  return { username: username, password: password };
}

// ── Code Sandbox ──

/**
 * Shell command blocklist — commands that should NOT be allowed
 */
const SHELL_BLOCKLIST = [
  'rm ', 'rmdir ', 'del ', 'rd ', 'format ', 'diskpart',
  'shutdown', 'reboot', 'taskkill', 'reg delete',
  'takeown', 'icacls', 'attrib',
  '> nul', '>nul', '2>nul',
  '|', '&&', '||', '`',
  '$(', '${'
];

/**
 * Shell command allowlist prefix check
 */
const SHELL_ALLOWED_PREFIXES = [
  'echo', 'dir', 'ls', 'cat', 'type', 'find', 'where',
  'git', 'node', 'npm', 'python', 'pip', 'npx',
  'cd', 'pwd', 'whoami', 'hostname', 'date', 'time',
  'cls', 'clear', 'more', 'head', 'tail',
  'ipconfig', 'ifconfig', 'netstat', 'ping', 'tracert',
  'systeminfo', 'ver', 'wmic',
  'powershell -Command "Get-', 'powershell -c "Get-',
  'curl', 'wget',
  'mkdir', 'copy', 'xcopy', 'move', 'ren',
  'code', '.\\'
];

/**
 * Validate a shell command for safety
 * @param {string} command - Raw shell command
 * @returns {{valid: boolean, reason?: string}}
 */
function validateShellCommand(command) {
  if (!command || typeof command !== 'string') return { valid: false, reason: '空命令' };

  var lower = command.toLowerCase().trim();

  // Check blocklist
  for (var i = 0; i < SHELL_BLOCKLIST.length; i++) {
    if (lower.indexOf(SHELL_BLOCKLIST[i]) >= 0) {
      return { valid: false, reason: '命令被禁止: ' + SHELL_BLOCKLIST[i] };
    }
  }

  // Check allowlist prefix
  var allowed = false;
  for (var j = 0; j < SHELL_ALLOWED_PREFIXES.length; j++) {
    if (lower.startsWith(SHELL_ALLOWED_PREFIXES[j].toLowerCase())) {
      allowed = true;
      break;
    }
  }

  if (!allowed) {
    return { valid: false, reason: '命令不被允许，请使用允许列表中的命令' };
  }

  return { valid: true };
}

/**
 * Create a safe VM sandbox for JS execution
 * Blocks require, process, import(), eval, Function constructor
 */
function createSafeSandbox() {
  return Object.freeze({
    console: {
      log: function() {
        var args = Array.prototype.slice.call(arguments);
        if (typeof process !== 'undefined' && process.send) {
          process.send({ type: 'console', method: 'log', args: args });
        }
      },
      error: function() {
        var args = Array.prototype.slice.call(arguments);
        if (typeof process !== 'undefined' && process.send) {
          process.send({ type: 'console', method: 'error', args: args });
        }
      }
    },
    // Safe globals
    Array: Array,
    Object: Object,
    String: String,
    Number: Number,
    Boolean: Boolean,
    Math: Math,
    Date: Date,
    RegExp: RegExp,
    Map: Map,
    Set: Set,
    Promise: Promise,
    JSON: JSON,
    parseInt: parseInt,
    parseFloat: parseFloat,
    isNaN: isNaN,
    isFinite: isFinite,
    encodeURI: encodeURI,
    decodeURI: decodeURI,
    encodeURIComponent: encodeURIComponent,
    decodeURIComponent: decodeURIComponent,
    Error: Error,
    TypeError: TypeError,
    RangeError: RangeError,
    SyntaxError: SyntaxError,
    Buffer: Buffer,
    // Result holder
    result: undefined
  });
}

module.exports = {
  encryptPrivateKey,
  decryptPrivateKey,
  readDecryptedDID,
  writeEncryptedDID,
  getNASCredentials,
  validateShellCommand,
  createSafeSandbox,
  SHELL_BLOCKLIST,
  SHELL_ALLOWED_PREFIXES
};
