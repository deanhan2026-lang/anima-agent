/**
 * ANIMA AGENT 4.0 — Centralized Endpoint Configuration
 *
 * 说明：底座程序不内置任何真实地址与凭据。
 *  - NAS / AnimaLink / LLM 的真实取值一律来自 .anima/config.json 或环境变量。
 *  - 本文件只保留「超时、默认模型族」这类非敏感常量。
 */

module.exports = {
  // AnimaLink API（本机 Flask，可用 ANIMA_ANIMLINK_BASE 覆盖）
  animlink: {
    base: process.env.ANIMA_ANIMLINK_BASE || 'http://127.0.0.1:5053',
    timeout: 5000
  },

  // NAS WebDAV —— base/username/password 必须在 config.json 的 nasUrl / nasAuth 提供
  nasWebdav: {
    base: '',
    timeout: 15000
  },

  // Default LLM
  llm: {
    defaultEndpoint: 'https://api.deepseek.com/v1/chat/completions',
    defaultModel: 'deepseek-chat',
    timeout: 60000
  },

  // SOMA
  soma: {
    diskCheckInterval: 30000,
    digestInterval: 300000,
    heartbeatStaleMinutes: 15
  }
};
