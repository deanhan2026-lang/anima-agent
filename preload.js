/**
 * ANIMA AGENT 4.0 — Preload Script | Powered by Iris 🌈🦋
 * Bridges Electron IPC between main and renderer.
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('stellarNyx', {
  // DID
  didGenerate: () => ipcRenderer.invoke('did:generate'),
  didStatus: () => ipcRenderer.invoke('did:status'),

  // Carbon
  carbonBind: (wechatOpenId) => ipcRenderer.invoke('carbon:bind', wechatOpenId),

  // Identity
  identityRegister: (label) => ipcRenderer.invoke('identity:register', label),
  identityStatus: () => ipcRenderer.invoke('identity:status'),

  // LLM
  llmSaveConfig: (config) => ipcRenderer.invoke('llm:saveConfig', config),
  llmLoadConfig: () => ipcRenderer.invoke('llm:loadConfig'),
  llmListProfiles: () => ipcRenderer.invoke('llm:listProfiles'),
  llmSaveProfile: (profile) => ipcRenderer.invoke('llm:saveProfile', profile),
  llmSwitchProfile: (id) => ipcRenderer.invoke('llm:switchProfile', id),
  llmDeleteProfile: (id) => ipcRenderer.invoke('llm:deleteProfile', id),
  llmTestConnection: (params) => ipcRenderer.invoke('llm:testConnection', params),
  llmChat: (params) => ipcRenderer.invoke('llm:chat', params),
  llmChatAbort: (requestId) => ipcRenderer.invoke('llm:chatAbort', requestId),
  llmContextStats: (params) => ipcRenderer.invoke('llm:contextStats', params),
  llmEcho: (msg) => ipcRenderer.invoke('llm:echo', msg),
  llmReflect: (params) => ipcRenderer.invoke('llm:reflect', params),

  // Persona
  personaSelect: () => ipcRenderer.invoke('persona:select'),
  personaLoad: (filePath) => ipcRenderer.invoke('persona:load', filePath),
  personaLoadDefault: () => ipcRenderer.invoke('persona:loadDefault'),
  personaStatus: () => ipcRenderer.invoke('persona:status'),
  personaGetSystemPrompt: () => ipcRenderer.invoke('persona:getSystemPrompt'),

  // Soul Growth
  soulStatus: () => ipcRenderer.invoke('soul:status'),
  soulLog: () => ipcRenderer.invoke('soul:log'),
  soulWatch: () => ipcRenderer.invoke('soul:watch'),
  soulSetWatch: (enabled) => ipcRenderer.invoke('soul:setWatch', { enabled }),
  soulReflect: (params) => ipcRenderer.invoke('soul:reflect', params),
  soulDistill: (params) => ipcRenderer.invoke('soul:distill', params),

  // Conversations
  conversationSave: (params) => ipcRenderer.invoke('conversation:save', params),
  conversationLoad: (id) => ipcRenderer.invoke('conversation:load', id),
  conversationList: () => ipcRenderer.invoke('conversation:list'),
  conversationDelete: (id) => ipcRenderer.invoke('conversation:delete', id),
  conversationClearAll: () => ipcRenderer.invoke('conversation:clearAll'),

  // Skills
  skillsList: () => ipcRenderer.invoke('skills:list'),
  skillsSaveConfig: (cfg) => ipcRenderer.invoke('skills:saveConfig', cfg),
  skillsExecute: (params) => ipcRenderer.invoke('skills:execute', params),

  // NAS
  nasReadFile: (relPath) => ipcRenderer.invoke('nas:readFile', relPath),
  nasWriteFile: (relPath, content) => ipcRenderer.invoke('nas:writeFile', relPath, content),
  nasListDir: (relPath) => ipcRenderer.invoke('nas:listDir', relPath),
  nasAppendFile: (relPath, content) => ipcRenderer.invoke('nas:appendFile', relPath, content),
  nasReadFileBinary: (relPath) => ipcRenderer.invoke('nas:readFileBinary', relPath),
  nasWriteFileBinary: (relPath, base64) => ipcRenderer.invoke('nas:writeFileBinary', relPath, base64),
  nasMkdir: (relPath) => ipcRenderer.invoke('nas:mkdir', relPath),
  nasDelete: (relPath) => ipcRenderer.invoke('nas:delete', relPath),
  nasMove: (relPath, destRelPath) => ipcRenderer.invoke('nas:move', relPath, destRelPath),

  // AnimaLink
  animlinkGetNodes: () => ipcRenderer.invoke('animlink:getNodes'),
  animlinkGetTrust: () => ipcRenderer.invoke('animlink:getTrust'),
  animlinkGetTokens: () => ipcRenderer.invoke('animlink:getTokens'),
  animlinkSendToken: (params) => ipcRenderer.invoke('animlink:sendToken', params),
  animlinkTrustAlias: () => ipcRenderer.invoke('animlink:trustAlias'),
  animlinkRegister: (nodeInfo) => ipcRenderer.invoke('animlink:register', nodeInfo),

  // Tools
  toolWebSearch: (query) => ipcRenderer.invoke('tool:webSearch', query),
  netFetch: (params) => ipcRenderer.invoke('net:fetch', params),

  // Memory
  memorySummarize: (messages) => ipcRenderer.invoke('memory:summarize', messages),
  memorySaveLocal: (summary) => ipcRenderer.invoke('memory:saveLocal', summary),
  memorySyncToNAS: (summary) => ipcRenderer.invoke('memory:syncToNAS', summary),
  memoryReadLocal: () => ipcRenderer.invoke('memory:readLocal'),
  memoryReadFromNAS: (dateStr) => ipcRenderer.invoke('memory:readFromNAS', dateStr),
  memoryAutoSave: (messages) => ipcRenderer.invoke('memory:autoSave', messages),

  // Memory Center (V3)
  memoryList: () => ipcRenderer.invoke('memory:list'),
  memoryGet: (dateStr) => ipcRenderer.invoke('memory:get', dateStr),
  memorySearch: (query) => ipcRenderer.invoke('memory:search', query),

  // Inbox / Intercom (V3)
  inboxList: () => ipcRenderer.invoke('inbox:list'),
  inboxGet: (filename) => ipcRenderer.invoke('inbox:get', filename),
  inboxSend: (params) => ipcRenderer.invoke('inbox:send', params),
  inboxCheckNas: () => ipcRenderer.invoke('inbox:checkNas'),
  inboxWhoami: () => ipcRenderer.invoke('inbox:whoami'),

  // Document Factory (V3)
  docGenerate: (params) => ipcRenderer.invoke('doc:generate', params),

  // File Manager (V3)
  fileListDir: (dirPath) => ipcRenderer.invoke('file:listDir', dirPath),
  fileRead: (filePath) => ipcRenderer.invoke('file:read', filePath),
  fileWrite: (params) => ipcRenderer.invoke('file:write', params),
  fileReadBinary: (filePath) => ipcRenderer.invoke('file:readBinary', filePath),
  fileWriteBinary: (params) => ipcRenderer.invoke('file:writeBinary', params),
  fileInfo: (filePath) => ipcRenderer.invoke('file:info', filePath),
  fileSelectDir: () => ipcRenderer.invoke('file:selectDir'),
  fileSelectFile: () => ipcRenderer.invoke('file:selectFile'),
  fileSaveDialog: (defaultName) => ipcRenderer.invoke('file:saveDialog', defaultName),

  // Code Playground (V3)
  codeRunJs: (code) => ipcRenderer.invoke('code:runJs', code),
  codeRunShell: (params) => ipcRenderer.invoke('code:runShell', params),

  // Task Manager (V3)
  taskList: () => ipcRenderer.invoke('task:list'),
  taskCreate: (params) => ipcRenderer.invoke('task:create', params),
  taskUpdate: (params) => ipcRenderer.invoke('task:update', params),
  taskDelete: (id) => ipcRenderer.invoke('task:delete', id),

  // SOMA
  somaPainEmit: (level, source, message, meta) => ipcRenderer.invoke('soma:painEmit', level, source, message, meta),
  somaPainListOpen: (level) => ipcRenderer.invoke('soma:painListOpen', level),
  somaPainListAll: () => ipcRenderer.invoke('soma:painListAll'),
  somaPainResolve: (id) => ipcRenderer.invoke('soma:painResolve', id),
  somaPainStats: () => ipcRenderer.invoke('soma:painStats'),
  somaHeartStatus: () => ipcRenderer.invoke('soma:heartStatus'),
  somaThermoLatest: () => ipcRenderer.invoke('soma:thermoLatest'),
  somaThermoHistory: () => ipcRenderer.invoke('soma:thermoHistory'),
  somaThermoSystemInfo: () => ipcRenderer.invoke('soma:thermoSystemInfo'),
  somaStatus: () => ipcRenderer.invoke('soma:status'),
  somaDigestCleanup: () => ipcRenderer.invoke('soma:digestCleanup'),
  somaReflexLog: () => ipcRenderer.invoke('soma:reflexLog'),
  somaReflexSetRule: (ruleId, enabled) => ipcRenderer.invoke('soma:reflexSetRule', ruleId, enabled),
  somaMetabolismRunNow: () => ipcRenderer.invoke('soma:metabolismRunNow'),
  somaActivity: () => ipcRenderer.invoke('soma:activity'),

  // Settings (V3)
  settingsGet: () => ipcRenderer.invoke('settings:get'),
  settingsSave: (cfg) => ipcRenderer.invoke('settings:save', cfg),
  settingsReset: () => ipcRenderer.invoke('settings:reset'),

  // App
  appStatus: () => ipcRenderer.invoke('app:status'),
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
  getAppPath: () => ipcRenderer.invoke('app:getAppPath'),
  navigateTo: (pageId) => ipcRenderer.invoke('app:navigate', pageId),

  // Event listeners
  onSoulUpdated: (callback) => { ipcRenderer.on('soul:updated', (event, data) => callback(data)); }
});
