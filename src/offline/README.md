# 团队工作台离线依赖

此目录配套工作台源码。将源码和离线包一起复制到目标环境，保持目录结构。两套安装入口在项目根目录，分别安装 Windows 客户端和 Linux 中央节点的依赖。

| 目标 | 包位置 | 安装入口 |
| --- | --- | --- |
| Windows x64 用户版和管理端 | `src/offline/windows-x64/` | 双击 `install-offline.cmd` |
| Ubuntu 22.04 amd64 中央节点 | `src/offline/ubuntu-22.04-amd64/` | 管理员版首次连接时自动检查并安装缺失组件 |

从 CodeHub 克隆源码时，在联网机器上安装 Git LFS 并运行 `git lfs pull`，下载 Windows 与 Ubuntu 的离线归档后再复制到离线环境。

### Windows 用户版和管理端

双击 `install-offline.cmd`。它会校验离线包和源码锁文件，在项目 `.tools/` 下准备 Node.js 24.21.0 与 npm 11.19.0，从本地缓存安装锁定的 npm 依赖，解压 Electron 44.3.0，然后构建 `dist/user` 和 `dist/admin`。成功后用 `start-user-dev.cmd` 或 `start-admin-dev.cmd` 启动所需版本。

Windows 目标需具备系统自带的 PowerShell 5.1 和 `tar.exe`。便携 Node.js 及其 npm 随包提供。安装过程中 npm 启用 `--offline` 并跳过项目依赖的安装钩子，Electron 使用已校验的独立压缩包。应用构建与启动所用的 Windows 原生 npm 包也位于离线缓存中。

离线包与当前 `package-lock.json` 匹配。升级依赖后重新准备并交付包。安装前如果已有工作台进程，建议从托盘退出再安装。模型会话使用用户选择的 Codex CLI、Cursor Agent CLI 或 Claude Code CLI，按需单独准备和认证。

### Ubuntu 中央节点

服务器能够通过 SSH 访问后，在带离线包的管理员版用 root 或 sudo 账号连接。首次连接如发现依赖缺失，管理员版会通过 SSH 上传并校验 APT 包，安装缺失组件后继续验证连接。依赖准备完成后，在管理员版初始化团队空间。

也可在服务器的项目目录执行手动安装：

```bash
sudo bash install-offline-linux.sh
```

手动安装只需传输根目录的 `install-offline-linux.sh` 和 `src/offline/ubuntu-22.04-amd64/`，保持相对路径。安装器使用包内 APT 索引和独立的临时包缓存，覆盖 Python、OpenSSH/SFTP、ACL、`procps`、`passwd`、systemd、Supervisor 及传递依赖。

安装成功后，通过工作台管理端完成中央节点初始化、账号和共享目录配置。Supervisor 容器需要按项目的[服务端部署说明](../../docs/deployment-guide.md#linux-sshsftp-部署)保留现有服务管理配置。APT 会保护已安装的依赖关系，遇到版本不兼容时需要按目标服务器重新生成匹配的包。

### 清单与重建

- Windows 的 `manifest.json` 记录版本、源地址和 SHA-256。准备脚本 `scripts/package-offline-windows.py` 从 Node.js 官方 ZIP 和校验文件、Electron 官方 ZIP、按 `package-lock.json` 准备的 npm 缓存生成包。每个 npm 压缩包分别按锁文件校验。
- Ubuntu 的 `manifest.json` 记录固定上游快照、软件包版本和 SHA-256。`python scripts/package-offline-ubuntu.py` 从 Ubuntu 快照及官方镜像获取同一组文件，根据快照校验并生成离线 APT 归档。
- Python 和下载工具用于联网打包机制作或更新依赖包。目标 Windows 安装器使用已随包提供的工具链。
