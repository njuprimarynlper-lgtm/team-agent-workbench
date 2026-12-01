# 团队工作台

在 Windows 上使用 Codex、Cursor 或 Claude Code 工作会话。个人工作可以直接在本机开始。团队项目通过 Linux 中央节点共享资料和成果。

[Windows 启动](#install) · [配置模型](#model-setup) · [接入中央节点](#server-requirements) · [使用手册](#manual) · [开发构建](#development)

<a id="install"></a>
<a id="requirements"></a>

## Windows 安装与启动

适用于 Windows x64，已在 Windows 11 x64 验证。普通成员和项目管理员使用**用户版**，负责部署中央节点与开通成员的团队管理员使用**管理员版**。

| 交付方式 | 怎么启动 |
| --- | --- |
| 源码与 `src/offline/` 离线包 | 双击 [`install-offline.cmd`](install-offline.cmd)，完成后双击对应版本的启动脚本。便携 Node.js、npm、Electron 和锁定的依赖随包提供。 |
| 源码在线启动 | 准备 **Node.js 22.12+ x64（含 npm）**、Windows PowerShell 5.1，以及可下载 npm 依赖和 Electron 的网络。双击对应版本的启动脚本。 |
| 完整安装包或免安装 ZIP | 安装或完整解压后打开应用。桌面运行环境随包提供。 |

- 用户版：[`start-user-dev.cmd`](start-user-dev.cmd)
- 管理员版：[`start-admin-dev.cmd`](start-admin-dev.cmd)

源码启动脚本会核对依赖、构建应用并显示进度。Windows 离线安装还需要系统自带的 `tar.exe`。将源码与离线包一同复制，保持目录结构。 [离线依赖与校验说明](src/offline/README.md)

<a id="project-dependencies"></a>
<a id="node-options"></a>
<a id="download-network"></a>

### 在线启动与更新

已有符合要求的 Node.js 和 npm 可以直接复用。首次安装依赖时，npm 和 Electron 均使用本机下载网络。更新源码前从系统托盘退出工作台，再运行相同的启动脚本。若依赖锁文件已更新，请使用对应版本的离线包。

<a id="model-setup"></a>

## 模型与会话

按需准备一种模型 CLI，在用户版的 **agent管理** 中检测程序、选择模型并登录。CLI 路径留空时，工作台会尝试自动检测。模型账号与中央节点成员账号分别登录。

| 模型 | 准备方式 |
| --- | --- |
| Codex | 安装 Codex CLI 或 Codex 桌面版。需要桌面同步时，可在会话输入框上方打开同步设置。 |
| Cursor | 安装 Cursor Agent CLI，或用 `scripts/prepare-runtimes.ps1` 准备仓库配套运行文件。桌面联动使用本机 Cursor 桌面版。 |
| Claude Code | 单独安装 Claude Code CLI，并完成模型认证。 |

进入用户版后，可先在「未分项目」创建本机会话，也可连接已开通的团队项目。需要向团队发布成果时，从项目成果库选择对应成果进行分享。

<a id="server-requirements"></a>

## 首次接入中央节点

1. 准备一台可通过 SSH 访问的 Linux 服务器、root 或可执行 sudo 的管理账号，以及专用的空团队目录。容器部署前请确认其服务管理方式。
2. 在**管理员版**填入服务器和管理账号，核对首次连接时显示的服务器身份。带离线包的管理员版会检查 Ubuntu 22.04 amd64 的运行依赖，并在需要时上传 APT 包、安装缺失的组件。
3. 管理权限验证通过后，初始化团队空间并开通成员。成员再用**用户版**登录中央节点。

中央节点使用 Python、OpenSSH/SFTP、Linux 账号与组、ACL，以及 systemd 或受支持的 Supervisor。其他发行版可按[服务端部署说明](docs/deployment-guide.md#linux-sshsftp-部署)准备依赖。Ubuntu 节点也可以用 [`install-offline-linux.sh`](install-offline-linux.sh) 手动安装。

<a id="manual"></a>

## 使用手册与排障

- 功能操作：[使用指南](docs/user-guide.md) · [离线网页手册](用户手册.html)
- 服务与网络：[部署指导](docs/deployment-guide.md) · [管理端网络出口](docs/network-egress.md)

<a id="troubleshooting"></a>
<a id="install-errors"></a>

启动失败时，在启动窗口点「查看日志」，或查看项目下的 `.test-data/launcher/`。应用运行中的故障可从「日志与分析」查看并导出。 [日志与诊断说明](docs/logging.md)

<a id="development"></a>

## 开发与构建

```powershell
npm.cmd ci
node .\node_modules\electron\install.js
npm.cmd run build
npm.cmd run check
```

`build` 生成 `dist/user` 和 `dist/admin`。`check` 执行类型检查、后台测试和隔离构建。打包用户版前先准备 Cursor Agent 运行文件，再执行 `npm.cmd run package`。 [依赖与版本](package.json) · [后台验证说明](docs/background-testing.md)
