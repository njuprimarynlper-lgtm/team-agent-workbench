# TeamAgent 工具箱第三方接入指南

在工作台打开「工具箱 → 添加工具」。可填写 MCP 地址、选择 Skill 目录，或导入把多个入口组合在一起的 `toolbox.json`。导入后直接登记并检测，检测通过的入口即可使用。

## 选择接入方式

| 交付内容 | 接入方式 | 用户怎么用 |
|---|---|---|
| 一个 MCP 服务 | 填写 Streamable HTTP 服务地址，检测后选择要展示的工具 | 填参数并直接运行 |
| 一个 Skill | 选择包含 `SKILL.md` 的目录 | 在兼容的会话中使用 |
| MCP 和 Skill 的组合 | 导入工具目录下的 `toolbox.json` | 在同一张卡片直接查数据，或在会话中按 Skill 完成分析 |

MCP 接入沿用标准协议。工作台通过 `tools/list` 发现工具、读取参数结构，通过 `tools/call` 发起调用。工具箱直接运行支持无需服务登录的 Streamable HTTP 端点。需要 OAuth、凭据或 stdio 的 MCP 可沿用原有会话配置。[MCP 工具规范](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) · [MCP 传输规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)

Skill 沿用 Agent Skills 的目录结构。工具箱登记所选目录并读取说明。点「在会话中使用」时，工作台检查目标会话能否发现该 Skill，再提交填写的任务。组合清单中带 MCP 依赖的 Skill 当前使用 Codex 会话，工作台会核对会话里已启用的 MCP 端点和工具名。[Agent Skills 规范](https://agentskills.io/specification)

## 示例 · 无线指标核查

开发者部署 MCP 服务，使它在 `tools/list` 中返回 `query_cell_kpi`，并提供一个指导 AI 如何核查小区指标的 Skill。

```text
radio-kpi/
├── toolbox.json
└── skills/
    └── radio-kpi-review/
        └── SKILL.md
```

`toolbox.json` 示例中的地址需要换成实际 MCP 端点。升级时沿用 `id`，递增三段数字版本号 `version`，再重新导入清单。入口的 `requires` 引用同一清单中 MCP 入口的 `id`。

```json
{
  "schemaVersion": 1,
  "id": "example.radio-kpi",
  "name": "无线指标核查",
  "version": "1.0.0",
  "description": "查询小区指标，并在会话中结合取数结果进行核查。",
  "entries": [
    {
      "id": "query-kpi",
      "type": "mcp",
      "label": "查询指标",
      "transport": "streamable-http",
      "url": "https://mcp.example.com/radio-kpi/mcp",
      "tool": "query_cell_kpi"
    },
    {
      "id": "review-kpi",
      "type": "skill",
      "label": "开始核查",
      "path": "skills/radio-kpi-review",
      "requires": ["query-kpi"]
    }
  ]
}
```

`SKILL.md` 最小示例。

```markdown
---
name: radio-kpi-review
description: 核查指定小区的指标异常，适用于用户提供小区和分析时间范围时。
---

# 无线指标核查

1. 确认目标小区、时间范围和时区。
2. 调用配置的 MCP 工具 `query_cell_kpi`，核对返回的字段和取数范围。
3. 给出异常发现、依据和仍需验证的事项。引用指标名、时间范围及数据来源。
```

导入成功后，用户点「查询指标」填写小区和时段，点「开始核查」选择一个能识别该 Skill 和 MCP 的会话。两种入口共用同一个服务定义。

## 工作台处理规则

- **直接接入。** 保存后显示工具卡。通过检测的入口直接可用，无需审批或逐次确认。请在清单里填写不含凭据的服务地址。
- **逐项显示状态。** 地址连不上或 MCP 未公布指定工具时，可在工具卡重新检测。会话缺少 Skill 或 MCP 时，工作台会指出缺失项。Skill 相对路径使用正斜杠，以清单所在目录为根。导入后请保留该目录。
- **保留运行记录。** MCP 的表单优先支持文本、数字、布尔值和枚举，复杂参数可输入 JSON。工具箱记录状态、起止时间和结果。超过 128 KiB 的结果只保留开头预览。取消或超时后，可先核对服务端结果再决定是否重试。
- **保持各自的运行入口。** 当前内置工具继续打开原页面。外部工具通过清单或直接导入登记，MCP 与 Skill 分别沿用自己的运行方式。新增 CLI 等类型时，由工作台补对应适配，这些类型可以加入同一个目录。

## 首版验收

1. 单独添加 MCP 地址后能检测、发现工具、校验参数、执行并查看结果。
2. 单独添加 Skill 后能查看说明，能在可识别它的会话中使用。缺少依赖时能定位到具体入口。
3. 导入示例组合后，同一张卡片有两个入口。同一工具升级时更新原卡片。
4. 第三方按指南交付并接入成功，无需修改工作台源码。原有「错误轨迹分析」及其记录可以照常打开。
