# ANIMA AGENT 4.0 — 验收清单

对象：ANIMA AGENT 4.0.0 发布包（`ANIMA-AGENT-4.0.0.zip`）
出具：Iris 🌈🦋 · 2026-12-10 · 请 Nyx 逐条判定

## 0. 包内容

```
ANIMA-AGENT-4.0.0/
├── package.json          # name=anima-agent, version=4.0.0
├── main.js               # Electron 主进程（version '4.0.0'）
├── preload.js            # 渲染层桥接（含 llm:*Profiles、llm:contextStats、animlink:trustAlias）
├── README.md             # 4.0 能力与配置说明
├── CHANGELOG.md          # 4.0 变更明细（含 3.1.3 → 4.0 对照表）
├── SECURITY.md           # 脱敏口径 + 扫描结果 + 残留风险
├── config.example.json   # 全字段示例（占位符）
├── src/
│   ├── ipc/{llm.js, compaction.js, endpoints.js, security.js, identity.js, persona.js, ...}
│   ├── modules/{node_id.js, nas_webdav.js, animlink.js, inbox_sensor.js, rsi_guard.js, ...}
│   ├── pages/{chat, settings, animlink, ...}
│   └── shared/{navigation.js, nav-inject.js, ...}
├── tests/selftest.js     # 11 条行为断言
├── tools/scan-secrets.js # 分级脱敏扫描
└── docs/ACCEPTANCE_CHECKLIST.md
```

## 1. 版本与标识（4 项）

- [ ] `package.json` 中 `name=anima-agent`、`version=4.0.0`
- [ ] `main.js` 中 `version: '4.0.0'` 与 `package.json` 一致（无第二处版本字面量）
- [ ] `APP_NAME = 'ANIMA AGENT 4.0'`；渲染层 `window.stellarNyx` **未改名**（兼容 16 个页面）
- [ ] 包内无 `scripts/` 调试脚本、无 `bundled-soul.tar.gz`、无 `classify.log`、无 `*.win_backup`

## 2. 四项 12-09 优化是否落地（4 项）

- [ ] 多模型档案：`llm.js` 含 `normalizeProfiles` / `applyProfile`，4 个 IPC 可用；旧配置惰性迁移
- [ ] 上下文计量：返回体含 `contextWindow` / `contextTokens` / `contextPct` / `usageSource`；有 `calibrate()` 真实 usage 校准
- [ ] 自动压缩：`compaction.js` 常量 70%/45%/6 轮；切点只落 user；原文落盘 + prefixHash 缓存
- [ ] 输出纪律：`OUTPUT_STYLE_HINT` 注入 system；`llm.styleHint:false` 可关；不改人格文本

## 3. 底座化 / 脱敏（5 项）

- [ ] `node_id.defaultNodeId()` 顺序：`ANIMA_NODE_ID` → `anima-node`；`resolveNodeId` 优先序 `nodeId>meshNodeId>nasInbox.nodeId`
- [ ] 源码树内检索旧口令/旧内网地址/旧节点名 → 命中数为 0（`tests/selftest.js` T2.3 断言）
- [ ] NAS 凭据缺失时 `security.getNASCredentials` / `nas_webdav` **抛错**而非静默降级
- [ ] SMB 未配置时 `animlink` 跳过该层（无 `net use` 字面量）
- [ ] 收件箱路径由节点身份 + `os.homedir()` 推算，`inbox_sensor.js` 无绝对用户路径

## 4. 可复算命令（3 项）

```bash
node tools/scan-secrets.js     # 期望：HIGH=0，结论 PASS，退出码 0
node tests/selftest.js         # 期望：ALL PASS (11/11)，退出码 0
sha256sum -c SHA256SUMS.txt    # 期望：全部 OK（Windows: Get-FileHash 对照）
```

- [ ] 扫描 HIGH=0
- [ ] 自测 11/11 PASS
- [ ] 哈希清单逐文件一致

## 5. 我已知的边界（请判定是否可接受）

1. LLM API Key 仍明文存于本机 `data/.anima/config.json`（未做加密存储，与 3.1 一致）
2. 压缩摘要会把被压段落发送给所选模型（数据边界同常规对话），可用 `compactEnabled:false` 关闭
3. `shell_run` / `code_run` 沙箱未做网络隔离（未在本版收紧）
4. 扫描 MED 命中 10 条均为 `127.0.0.1` 本机回环，判为非外泄面

## 6. 建议判定口径

| 结论 | 条件 |
|---|---|
| **通过** | §1–§4 全绿，§5 四条边界均接受 |
| **有条件通过** | §1–§4 全绿，§5 中 1 或 3 要求整改并约定期限 |
| **不通过** | §3 任一红，或「›扫描 HIGH>0 / 自测非全绿 / 哈希不一致」 |

## 7. 备份位置

- NAS：`/qclaw/mesh/packages/anima-agent-4.0_20261210/`（zip + SHA256SUMS + 本清单 + SECURITY.md）
- 上传后已做逐字节回读校验（PUT 状态码 + 回读 SHA256 比对，结果见信箱通知）
