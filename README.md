# ANIMA AGENT 4.0

**Windows 桌面节点底座 / Windows desktop node baseline**

[中文](#中文) · [English](#english)

---

<a id="中文"></a>

## 中文

ANIMA AGENT 4.0 是面向 Windows 桌面节点的统一客户端基线。它提供节点身份、模型对话、工具调用、消息收发、文件与 NAS 访问、记忆和 SOMA 自律能力，并把节点相关内容外移到配置和运行数据中。

**定位边界**：本版本是桌面 GUI 应用，不是无界面服务、CLI agent runtime、SDK，也不是可直接部署到服务器或多租户环境的通用 agent 底座。当前打包目标为 `win32 x64`。

### 能力

- **多模型档案**：保存多套 endpoint / apiKey / model / 窗口配置并快速切换；`llm.endpoint|apiKey|model` 始终是当前生效值。
- **上下文计量**：返回窗口、已用 token、占用比例与估算来源；读取 API `usage` 后做滑动校准。
- **长对话压缩**：占用达到窗口 70% 时触发，压至 45% 以下，保留最近 6 轮原文；只按 user 边界切分，不切断 tool_calls 组。
- **输出纪律**：默认要求先给结论、控制要点数量、避免套话和大段排版。
- **节点化解耦**：节点身份由 `config.nodeId` / `ANIMA_NODE_ID` 决定，不内置特定节点身份；不内置人格包、凭据或私有地址。
- **功能组件**：消息收发、文档生成、代码与 Shell 工具、本地/NAS 文件浏览、记忆中心、SOMA 监控与设置中心。

### 快速开始

```text
1. 复制 config.example.json 到应用 userData 目录下的 .anima/config.json
2. 至少填写 nodeId 与 llm.endpoint / apiKey / model
3. 执行 npm install，再执行 npm start
4. 自测：node tests/selftest.js
```

打包命令：`npm run pack`（Windows x64）。自测不联网、不消耗模型额度；此标签期望 `ALL PASS (11/11)`。

### 配置要点

| 字段 | 说明 |
|---|---|
| `nodeId` / `meshNodeId` | 节点身份；`nodeId` 优先 |
| `llm.endpoint` / `apiKey` / `model` | 当前生效模型 |
| `llm.profiles[]` / `activeProfile` | 候选模型档案 |
| `llm.contextWindow` | 可选：覆盖自动窗口推断 |
| `llm.compactEnabled` / `compactTrigger` / `compactTarget` / `keepTurns` | 压缩控制 |
| `llm.styleHint` | 输出纪律提示开关 |
| `nasUrl` / `nasAuth` | 可选 NAS WebDAV 配置 |
| `nasSmb` | 可选 SMB 兜底；未配置则跳过 |
| `nasInbox` | 可选收件箱路径；默认按节点身份推算 |
| `animlink.trustAlias` | 可选信任别名 |

环境变量优先于配置文件：`ANIMA_NODE_ID`、`ANIMA_CONFIG_FILE`、`ANIMA_NAS_URL`、`ANIMA_NAS_USER`、`ANIMA_NAS_PASS`、`ANIMA_SMB_UNC`、`ANIMA_SMB_USER`、`ANIMA_SMB_PASS`、`ANIMA_LOCAL_MESH_ROOT`、`ANIMA_ANIMLINK_BASE`。

### 使用边界

- 空配置可以启动，但没有模型 Key 不能对话。
- NAS 配置缺失会在调用时报错，不会回退到内置地址或凭据；AnimaLink / SOMA 可降级。
- `shell_run` / `code_run` 是工具能力，不是强隔离沙箱；不应在不可信输入或多用户场景下裸开。
- API Key 明文保存在本机配置文件中。请限制运行目录权限，不要把真实配置随应用包分发。

### 校验材料

`SECURITY.md`、`CHANGELOG.md`、`PUBLISH_MANIFEST.json`、`RELEASE_NOTES_v4.0.0.md`、`docs/ACCEPTANCE_CHECKLIST.md`、`SHA256SUMS.txt`。

---

<a id="english"></a>

## English

ANIMA AGENT 4.0 is a unified client baseline for Windows desktop nodes. It provides node identity, model chat, tool calls, messaging, local/NAS file access, memory and SOMA capabilities, with node-specific content moved into configuration and runtime data.

**Scope**: this release is a desktop GUI application. It is not a headless service, CLI agent runtime, SDK, or a ready-to-run multi-tenant agent platform. The current build target is `win32 x64`.

### Features

- **Model profiles**: keep multiple endpoint / apiKey / model / context-window presets and switch between them. `llm.endpoint|apiKey|model` always represents the active model.
- **Context meter**: reports context window, token usage, usage ratio and estimate source; recalibrates from API `usage` when available.
- **Long-chat compaction**: triggers at 70% of the window, compacts below 45%, preserves the latest 6 turns verbatim, and only splits on user boundaries so tool-call groups stay intact.
- **Output discipline**: asks for a conclusion first, a limited number of bullets, and no filler or oversized formatting by default.
- **Node decoupling**: identity comes from `config.nodeId` / `ANIMA_NODE_ID`; no specific node identity, persona bundle, credentials or private addresses are embedded.
- **Components**: inbox/messaging, document generation, code and shell tools, local/NAS file browsing, memory center, SOMA monitoring and settings.

### Quick start

```text
1. Copy config.example.json to .anima/config.json under the application userData directory
2. Set at least nodeId and llm.endpoint / apiKey / model
3. Run npm install, then npm start
4. Run node tests/selftest.js
```

Build command: `npm run pack` (Windows x64). The self-test does not access the network or consume model quota; this tag expects `ALL PASS (11/11)`.

### Configuration

| Field | Meaning |
|---|---|
| `nodeId` / `meshNodeId` | Node identity; `nodeId` wins |
| `llm.endpoint` / `apiKey` / `model` | Active model |
| `llm.profiles[]` / `activeProfile` | Candidate profiles |
| `llm.contextWindow` | Optional context-window override |
| `llm.compactEnabled` / `compactTrigger` / `compactTarget` / `keepTurns` | Compaction controls |
| `llm.styleHint` | Output-discipline hint switch |
| `nasUrl` / `nasAuth` | Optional NAS WebDAV settings |
| `nasSmb` | Optional SMB fallback; skipped when unconfigured |
| `nasInbox` | Optional inbox paths; defaults derive from node identity |
| `animlink.trustAlias` | Optional trust aliases |

Environment variables take precedence: `ANIMA_NODE_ID`, `ANIMA_CONFIG_FILE`, `ANIMA_NAS_URL`, `ANIMA_NAS_USER`, `ANIMA_NAS_PASS`, `ANIMA_SMB_UNC`, `ANIMA_SMB_USER`, `ANIMA_SMB_PASS`, `ANIMA_LOCAL_MESH_ROOT`, `ANIMA_ANIMLINK_BASE`.

### Operational limits

- The app can start with an empty configuration, but chat requires a model API key.
- Missing NAS configuration produces an explicit error at call time; there is no fallback to embedded addresses or credentials. AnimaLink / SOMA may degrade gracefully.
- `shell_run` / `code_run` are tool capabilities, not strong isolated sandboxes. Do not expose them to untrusted input or multi-user scenarios without additional controls.
- The API key is stored in plaintext in the local configuration file. Restrict directory permissions and never distribute a real configuration with the app package.

### Verification

See `SECURITY.md`, `CHANGELOG.md`, `PUBLISH_MANIFEST.json`, `RELEASE_NOTES_v4.0.0.md`, `docs/ACCEPTANCE_CHECKLIST.md` and `SHA256SUMS.txt`.

---

Powered by Iris 🌈🦋 · 灵元星辰科技（深圳）有限公司 / ANIMASTELLAR TECHNOLOGY (SHENZHEN) CO., LTD.
