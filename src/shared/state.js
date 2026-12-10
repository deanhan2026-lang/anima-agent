// STELLAR NYX 3.0 — Shared State
// Safety: always make page visible
try { document.body.style.opacity = '1'; } catch(_) {}

var StellarState = {
  did: null,
  didGenerated: false,
  publicKeyHex: null,
  carbonBound: false,
  identityRegistered: false,
  nodeId: null,
  trustSeed: 0,
  personaLoaded: false,
  personaName: null,
  llmConfigured: false,
  registeredAt: null,
  _logs: [],
  _initialized: false,

  init: async function() {
    if (this._initialized) return;
    this._initialized = true;
    try {
      var didR = await window.stellarNyx.didStatus();
      if (didR.exists) { this.did = didR.did; this.didGenerated = true; this.publicKeyHex = didR.publicKeyHex; }
    } catch(e) {}
    try {
      var idR = await window.stellarNyx.identityStatus();
      if (idR.registered) { this.identityRegistered = true; this.nodeId = idR.nodeId; this.trustSeed = idR.trustSeed || 0; this.registeredAt = idR.registeredAt; }
      if (idR.attestationCount > 0) this.carbonBound = true;
    } catch(e) {}
    try {
      var psR = await window.stellarNyx.personaStatus();
      if (psR.loaded) { this.personaLoaded = true; this.personaName = (psR.persona||{}).packageName || 'STELLAR NYX'; }
    } catch(e) {}
    try {
      var llmR = await window.stellarNyx.llmLoadConfig();
      if (llmR.success && llmR.config && llmR.config.apiKey) this.llmConfigured = true;
    } catch(e) {}
  },

  log: function(level, msg) {
    var now = new Date();
    var time = now.toTimeString().substring(0,8);
    this._logs.push({ time:time, level:level, message:msg, fullTime:now.toISOString() });
    if (this._logs.length > 100) this._logs = this._logs.slice(-50);
  },

  getCompletedSteps: function() {
    var s = {};
    if (this.didGenerated) s.did_gen = true;
    if (this.carbonBound) s.carbon_bind = true;
    if (this.llmConfigured) s.llm_config = true;
    if (this.personaLoaded) s.persona_load = true;
    if (this.identityRegistered) s.dashboard = true;
    return s;
  },

  reset: function() {
    this._logs = [];
    this._initialized = false;
  }
};

window.StellarState = StellarState;
