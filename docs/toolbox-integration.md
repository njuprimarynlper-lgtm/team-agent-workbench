# TeamAgent 工具箱第三方接入指南

在工作台打开「工具箱 → 添加工具」。可填写 MCP 地址、选择 Skill 目录，或导入把多个入口组合在一起的 `toolbox.json`。导入后直接登记并检测，检测通过的入口即可使用。

## 选择接入方式

| 交付内容 | 接入方式 | 用户怎么用 |
|---|---|---|
| 一个 MCP 服务 | 填写 Streamable HTTP 服务地址，检测后选择要展示的工具 | 填参数并直接运行 |
| 一个 Skill | 选择包含 `SKILL.md` 的目录 | 在兼容的会话中使用 |
| MCP 和 Skill 的组合 | 导入 `schemaVersion: 1` 的 `toolbox.json` | 在同一张卡片直接查数据，或在会话中按 Skill 完成分析 |
| 随包交付的 Skill | 导入 `schemaVersion: 2` 的 `toolbox.json` | 在工具卡中直接启动独立 Agent 运行 |

MCP 接入沿用标准协议。工作台通过 `tools/list` 发现工具、读取参数结构，通过 `tools/call` 发起调用。工具箱直接运行支持无需服务登录的 Streamable HTTP 端点。需要 OAuth、凭据或 stdio 的 MCP 可沿用原有会话配置。[MCP 工具规范](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) · [MCP 传输规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)

Skill 沿用 Agent Skills 的目录结构。工具箱登记所选目录并读取说明。点「在会话中使用」时，可选 Codex 或 Claude Code 会话，工作台先核对该会话能否发现 Skill。v1 组合清单中带 MCP 依赖的 Skill 使用 Codex 会话，工作台会核对会话里已启用的 MCP 端点和工具名。[Agent Skills 规范](https://agentskills.io/specification)

## 示例 · 在现有会话中完成无线指标核查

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

## 独立运行工具包约定

需要 Agent 执行的工具按一个包交付，配套 Skill 和资料随包分发。选择包根目录的 `toolbox.json` 导入，工作台会发现包内各个 Skill，并在工具卡显示独立运行入口。每次运行使用包内容的独立本机副本，请保留导入目录。以「无线指标核查」为例，包目录如下。

```text
radio-kpi/
├── toolbox.json
└── skills/
    └── radio-kpi-review/
        ├── SKILL.md
        └── references/        # 可选。放随包交付的参考资料
```

`toolbox.json` 示例。工具不依赖外部 MCP 时，可以省略 `mcpServers`。

```json
{
  "schemaVersion": 2,
  "id": "example.radio-kpi",
  "name": "无线指标核查",
  "version": "1.0.0",
  "description": "结合指定资料核查小区指标。",
  "mcpServers": [
    { "id": "radio-data", "url": "https://mcp.example.com/radio-kpi/mcp" }
  ]
}
```

- **包清单**使用 `schemaVersion: 2`。`id` 是工具的稳定标识，`name` 是工具卡名称，`version` 使用三段数字。升级沿用 `id` 并提高整包版本，配套 Skill 随包更新，无需单独声明 Skill 版本。`description` 可选。
- **配套 Skill**放在 `skills/<skill-name>/SKILL.md`，至少包含 `name` 和 `description`。`name` 与目录名一致，使用小写字母、数字和分隔连字符，最多 64 个字符。每个包可放 1–32 个 Skill，`SKILL.md` 每个最多 64 KiB。包内仅使用普通文件和目录，总计最多 64 MiB、2,048 个文件或目录、24 层目录。脚本、模板和引用资料使用包内相对路径。独立 Agent 可读取随包提供的 UTF-8 文件，当前执行环境未开放本地 Shell。
- **外部依赖**可选填 `mcpServers`，最多 16 个。每项包含服务标识 `id` 和无凭据的 Streamable HTTP `url`。`id` 以小写字母开头，可使用小写字母、数字、点、下划线和连字符，最多 64 个字符。Agent 在运行时发现服务发布的能力，清单无需枚举 MCP 方法。需要 MCP 登录的部署可沿用 v1 的现有会话入口。
- **Agent 选择**由工作台保存工具箱的默认 Agent、模型和思考强度。每张工具卡可单独配置默认值，运行前可临时覆盖。独立运行支持 Codex 和 Claude Code，复用已有登录或已配置的模型服务，使用本机网络。Codex 列出当前账号可用且通过工具调用验证的模型。Claude Code 提供 Sonnet、Opus 和 Haiku 的 CLI 模型别名，实际可用性由账号或模型服务决定。运行记录显示实际使用的 Agent 和模型。

Claude Code 需要支持 `--restricted` 的 CLI。独立运行可沿用已配置的 API 凭据、模型网关或仍有效的本机 OAuth 凭据。凭据到期时，在 Claude Code 重新登录后再运行。

### 运行时的两层记忆隔离

工具箱每次运行创建新线程和独立工作目录，只载入本次输入、用户主动选中的资料及包内 Skill。同一次运行中的追问可以延续上下文。下一次运行从空白上下文开始，单个工具也没有跨次记忆。保存的 Agent 设置和运行记录供界面使用，运行记录不会自动进入后续请求。

可为本次运行选择最多 8 个 UTF-8 文本文件，单个最多 16 MiB、合计最多 32 MiB。Agent 按文件范围读取资料。运行详情显示进度和结果，结果可复制到其他会话。每次运行最多 12 轮，空闲 15 分钟后自动结束。

| 层级 | 独立运行的约束 |
|---|---|
| 工作台 | 使用工具箱自己的上下文组装和运行记录。常规对话历史、项目日志、阶段摘要和历史成果均不自动读取，运行结束也不回写这些来源。用户可主动选入一段资料或把结果带回会话。 |
| Agent | 启动专用运行配置，关闭原生记忆读写。Codex 使用临时线程，Claude Code 使用独立配置和不落盘的会话。只加载包内 Skill、限定文件读取工具及工具包配置的服务。已有登录与适用的管理策略继续生效。 |

### 独立运行验收

1. 在全局 Skill 目录为空的环境导入工具包，运行能加载包内 Skill。导入两个带同名 Skill 的工具包，每个工具都只加载自己包内的版本。清单无需填写独立 Skill 版本或 MCP 方法名。
2. 在工具卡保存一个模型，再临时用另一个可用模型运行。以后打开工具时仍显示保存的默认值，运行记录显示实际使用的配置。
3. 在工作台项目日志、Agent 全局记忆、前一次同工具运行里分别放入不同标记。新运行的首条请求中只出现本次显式输入的标记。运行结束后，工作台项目日志和 Agent 原生记忆没有新增测试标记。
