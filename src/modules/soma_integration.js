/**
 * SOMA 集成模块 — 自律神经系统 2.0
 *
 * 六大子系统：
 *  - PainBus       痛觉信号（P0-P3）
 *  - Thermo        资源水位（CPU/内存/磁盘，带滞回）
 *  - HeartDaemon   心跳守护（身份自持 + 失联自愈）
 *  - ReflexEngine  反射弧（规则引擎，对疼痛信号自动反应）
 *  - Metabolism    代谢（定时归档旧对话 / 清理过期数据）
 *  - Homeostasis   稳态（身体状态 / 存活等级 / 活动模式）
 */

const path = require('path');
const fs = require('fs');
const { PainBus } = require('./pain_bus');
const { HeartDaemon } = require('./heartd');
const { Thermo } = require('./thermo');
const { ReflexEngine } = require('./soma_reflex');
const { Metabolism } = require('./soma_metabolism');
const { Homeostasis } = require('./soma_homeostasis');
const { InboxSensor } = require('./inbox_sensor');

let painBus = null;
let heartD = null;
let thermo = null;
let reflex = null;
let metabolism = null;
let homeostasis = null;
let inboxSensor = null;
let _animaDir = null;
let _getConfig = null;
let _saveConfig = null;

function defaultGetConfig(animaDir) {
  try {
    var fp = path.join(animaDir, 'config.json');
    if (fs.existsSync(fp)) return JSON.parse(fs.readFileSync(fp, 'utf-8'));
  } catch (_) {}
  return {};
}

function defaultSaveConfig(animaDir, cfg) {
  try {
    fs.writeFileSync(path.join(animaDir, 'config.json'), JSON.stringify(cfg, null, 2), 'utf-8');
  } catch (_) {}
}

/**
 * 初始化全部 SOMA 子系统
 * @param {string} animaDir - .anima 目录
 * @param {object} animlinkClient - AnimaLink 客户端（心跳/自愈用）
 * @param {function} getConfig - 读取 config.json 的回调
 */
function initSOMA(animaDir, animlinkClient, getConfig, saveConfig) {
  _animaDir = animaDir;
  _getConfig = getConfig || function() { return defaultGetConfig(animaDir); };
  _saveConfig = saveConfig || function(cfg) { defaultSaveConfig(animaDir, cfg); };

  // 痛觉信号
  painBus = new PainBus(animaDir);

  // SOMA→LLM 唤醒桥配置（TK-SOMA-WAKE-001 portable）：config.json soma.wake.{url,token,enabled}
  try {
    var _wakeCfg = (_getConfig ? _getConfig() : {}).soma || {};
    if (_wakeCfg.wake) painBus.setWakeConfig(_wakeCfg.wake);
  } catch (_) {}

  // 信箱感觉神经（SOMA 子系统 7）：新信件 → P1 → 唤醒 LLM 及时处理
  try {
    inboxSensor = new InboxSensor(animaDir, painBus, _getConfig);
    inboxSensor.start();
  } catch (_) { inboxSensor = null; }

  // 心跳守护（身份自持）
  heartD = new HeartDaemon(animaDir);
  heartD.setAnimlinkClient(animlinkClient);
  heartD.onStale(function(status) {
    painBus.emit('P2', 'heartbeat_stale', '心跳失联超 15 分钟，触发自愈', status);
  });
  heartD.start();

  // 资源水位
  thermo = new Thermo(animaDir, painBus);
  thermo.start();

  // 代谢
  metabolism = new Metabolism(animaDir, { painBus: painBus, getConfig: _getConfig });
  metabolism.start();

  // 稳态
  homeostasis = new Homeostasis(animaDir, {});

  // 反射弧（依赖其余子系统）
  reflex = new ReflexEngine(animaDir, {
    painBus: painBus,
    heartD: heartD,
    metabolism: metabolism,
    animlinkClient: animlinkClient,
    nasWebdav: loadNasModule(),
    getConfig: _getConfig,
    saveConfig: _saveConfig
  });
  // 反射弧总开关（配置 soma.reflexEnabled === false 时关闭）
  var somaCfg = _getConfig ? _getConfig().soma : null;
  if (somaCfg && somaCfg.reflexEnabled === false) reflex.setAll(false);
  reflex.start();

  console.log('[SOMA] 自律神经系统 2.0 已启动（PainBus / Thermo / HeartD / Reflex / Metabolism / Homeostasis / InboxSensor）');
  return { success: true };
}

function loadNasModule() {
  try { return require('./nas_webdav'); } catch (_) { return null; }
}

/**
 * 汇总 SOMA 全状态（供监控页 / 控制台 / app:status 使用）
 */
function getSOMAState() {
  var state = {
    subsystems: {
      painBus: painBus !== null,
      heartd: heartD !== null,
      thermo: thermo !== null,
      reflex: reflex !== null,
      metabolism: metabolism !== null,
      homeostasis: homeostasis !== null,
      inboxSensor: inboxSensor !== null
    },
    bodyState: 'healthy',
    bodyStateMeta: null,
    survivalLevel: 'L3',
    survivalMeta: '',
    activityMode: 'active',
    painStats: null,
    heartStatus: null,
    latestSample: null,
    systemInfo: null,
    reflexRules: [],
    reflexLog: [],
    inboxSensorStatus: null,
    metabolismStatus: null
  };

  try {
    var painStats = painBus ? painBus.getStats() : null;
    var sample = thermo ? thermo.getLatest() : null;
    var hs = heartD ? heartD.getStatus() : null;

    state.painStats = painStats;
    state.heartStatus = hs ? {
      running: !!hs.running,
      lastBeat: hs.lastBeat || null,
      elapsedSec: hs.elapsedSec || 0,
      isStale: !!hs.isStale,
      networkOk: heartD ? !!heartD.lastNetworkOk : false
    } : null;

    if (sample) {
      state.latestSample = {
        cpu: typeof sample.cpu === 'number' ? sample.cpu : 0,
        memory: sample.memory ? { used: sample.memory.used || '0', total: sample.memory.total || '0', percent: sample.memory.percent || 0 } : { percent: 0 },
        disk: sample.disk ? { freePercent: sample.disk.freePercent || 100, usedPercent: sample.disk.usedPercent || 0 } : { freePercent: 100 }
      };
    }

    if (thermo) {
      var si = thermo.getSystemInfo() || {};
      state.systemInfo = {
        hostname: si.hostname || 'unknown',
        platform: process.platform,
        arch: process.arch,
        cpus: si.cpus || 0,
        uptime: si.uptime || 0,
        totalMemory: si.totalMemory || 'N/A'
      };
    }

    // 身体状态
    var body = homeostasis ? homeostasis.computeBodyState(painStats, sample) : 'healthy';
    state.bodyState = body;
    var meta = require('./soma_homeostasis').BODY_STATES[body] || { label: body, color: '#888', icon: '⚪' };
    state.bodyStateMeta = meta;

    // 存活等级
    var cfg = _getConfig ? _getConfig() : {};
    var hasLLM = !!(cfg.llm && cfg.llm.apiKey);
    var hasMemory = fs.existsSync(path.join(_animaDir || '', 'memory'));
    var hasNetwork = !!(heartD && heartD.lastNetworkOk === true) || !!(cfg.nasInbox && cfg.nasInbox.path) || !!(cfg.nasAddr);
    state.survivalLevel = homeostasis ? homeostasis.computeSurvival(hasLLM, hasMemory, hasNetwork) : 'L3';
    state.survivalMeta = require('./soma_homeostasis').SURVIVAL_LEVELS[state.survivalLevel] || '';

    // 活动模式
    state.activityMode = homeostasis ? homeostasis.activityMode() : 'active';

    // 反射弧
    if (reflex) {
      state.reflexRules = reflex.getRules();
      state.reflexLog = reflex.getLog(20);
    }

    // 代谢
    if (metabolism) state.metabolismStatus = metabolism.getStatus();
    if (inboxSensor) state.inboxSensorStatus = inboxSensor.status();
  } catch (_) {}

  return state;
}

// ════════════════════════════════════════
// PainBus 操作
// ════════════════════════════════════════

function painEmit(level, source, message, meta) {
  return painBus ? painBus.emit(level, source, message, meta) : null;
}

function painListOpen(level) { return painBus ? painBus.listOpen(level) : []; }
function painListAll() { return painBus ? painBus.listAll() : []; }
function painResolve(id) { return painBus ? painBus.resolve(id) : { success: false, error: '未初始化' }; }
function painStats() {
  return painBus ? painBus.getStats() : { total: 0, open: 0, byLevel: { P0: 0, P1: 0, P2: 0, P3: 0 } };
}

// ════════════════════════════════════════
// Heartbeat
// ════════════════════════════════════════

function heartStatus() { return heartD ? heartD.getStatus() : { running: false }; }

// ════════════════════════════════════════
// Thermo
// ════════════════════════════════════════

function thermoLatest() { return thermo ? { sample: thermo.getLatest(), systemInfo: thermo.getSystemInfo() } : null; }
function thermoHistory() { return thermo ? thermo.getHistory() : []; }
function thermoSystemInfo() { return thermo ? thermo.getSystemInfo() : null; }

// ════════════════════════════════════════
// Reflex / Metabolism / Homeostasis
// ════════════════════════════════════════

function reflexLog(limit) { return reflex ? { success: true, log: reflex.getLog(limit || 20), rules: reflex.getRules() } : { success: false, error: '反射弧未初始化' }; }
function reflexSetRule(ruleId, enabled) { return reflex ? reflex.setRule(ruleId, enabled) : { success: false, error: '反射弧未初始化' }; }
function metabolismRunNow() {
  if (!metabolism) return { success: false, error: '代谢未初始化' };
  return metabolism.runNow();
}
function activityTouch() { return homeostasis ? homeostasis.touchActivity() : { success: true }; }
function inboxSensorStatus() { return inboxSensor ? inboxSensor.status() : { running: false }; }
function inboxSensorScanNow() {
  if (!inboxSensor) return { success: false, error: '信箱感觉神经未初始化' };
  return inboxSensor.scanOnce();
}

module.exports = {
  initSOMA,
  getSOMAState,
  painEmit,
  painListOpen,
  painListAll,
  painResolve,
  painStats,
  heartStatus,
  thermoLatest,
  thermoHistory,
  thermoSystemInfo,
  reflexLog,
  reflexSetRule,
  metabolismRunNow,
  activityTouch,
  inboxSensorStatus,
  inboxSensorScanNow
};
