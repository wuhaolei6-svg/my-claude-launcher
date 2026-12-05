# Claude Code 一键启动器

Windows 10/11 x64 的 Electron 桌面启动器。`1.0.1` 使用 DeepSeek 的 Anthropic 兼容接口运行 Claude Code；首次安装 Node.js 22 和 Claude Code，之后双击图标在选定目录打开独立 PowerShell 对话。

## 1.0.1 的凭证与模型

- 模型入口：`https://api.deepseek.com/anthropic`；主模型为 `deepseek-flash[1m]`，轻量及子任务模型为 `deepseek-flash`。启动时覆盖继承的 Anthropic、云平台及模型配置，不把 Gitee 发布凭证传给 Claude 进程。
- 当前分发要求是**内置发布者提供的 DeepSeek Key 和 Gitee 凭证**。它们只注入构建产物，不写入源码或 git 历史；构建工具在系统临时目录生成 `bundled-secrets.json`，通过 Electron resources 打包。
- **内置凭证不是安全保密方案，任何拿到 exe 的人都可能提取并使用它们。DeepSeek 凭证可能产生费用，Gitee 发布凭证可能暴露仓库写权限；即使仓库私有也一样。只向可信用户分发。** 若凭证泄露，应撤销并重新发包；恢复私有无法撤回已经下载的安装包。
- 用户自行覆盖的 DeepSeek Key 使用 Electron `safeStorage` / Windows DPAPI 保存到 `%APPDATA%/my-claude-launcher/settings.json`。DPAPI 仅保护本地设置，不保护安装包中的内置凭证。
- 从 `1.0.0` 升级时保留工作目录和下载源，使用包内 DeepSeek Key 替换旧的 Anthropic 配置；`1.0.1` 保存的自定义 DeepSeek Key 在后续重启和更新时保留。

## 开发与打包

开发机使用 Node.js 22+：

```powershell
npm ci
npm test
npm start
npm run dist:win
```

普通 `dist:win` 不包含内置凭证；运行时需要自行填写 DeepSeek Key，也不能匿名更新私有仓库。需要明确内置凭证的分发包时，在 Windows PowerShell 会话设置环境变量并使用显式开关：

```powershell
$env:DEEPSEEK_API_KEY = '你的 DeepSeek Key'
$env:GITEE_TOKEN = '你的 Gitee 凭证'
.\scripts\release.ps1 -PrepareOnly -EmbedCredentials
```

构建产物为 `dist/my-claude-launcher-1.0.1-setup.exe`、`.blockmap` 和 `latest.yml`。凭证资源位于包内，不能因源码中没有密钥就把 exe 当作可公开分发的文件。

下载 Electron 受限时可使用可信镜像，但不要关闭 TLS 或哈希校验。macOS 可以用已校验的 Windows Electron、7zip 和 NSIS 工具链交叉构建；不能在 Mac 上验证 Windows 安装、DPAPI 或终端启动。未签名安装包可能触发 SmartScreen，正式分发建议代码签名，不要要求用户关闭系统防护。

## 用户使用

1. 内置凭证的版本普通双击后自动安装缺失环境并启动对话，不需要填写 Key 或点击安装；首次下载仍需联网。
2. 如需覆盖 Key、选择下载源或工作目录，使用 `--settings` 打开设置页，再点击“安装并保存配置”。复用可用的 Node.js 22+；否则下载官方 Windows ZIP，校验 SHA256 后安装到私有环境。Claude Code 安装在私有 npm prefix 中，不改系统 PATH 或全局用户环境变量，不需要管理员权限。
3. 日常双击图标检查真实环境和更新，再启动终端；发现更新会分别询问是否下载、是否安装。启动器不绕过 Claude Code 自身的首次安全确认。

环境位于 `%APPDATA%/my-claude-launcher/env/`。卸载程序不主动删除该目录或密钥设置；彻底清除前请先确认目录。修复或改配置时，在实际 exe 路径后加 `--settings`，例如：

```powershell
& "$env:LOCALAPPDATA\Programs\my-claude-launcher\My Claude Launcher.exe" --settings
```

## 私有 Gitee 更新与发布

`launcher-config.json` 指定 `whl555/my-claude-launcher`，当前按发布者要求保持公开；未来改为私有时仍可通过内置凭证更新。内置 Gitee 凭证的版本通过鉴权 API 查询 Release 和附件，并按附件 ID 下载 `latest.yml` 与 exe；**私有仓库的网页附件地址加 access_token 仍会被拒绝，因此不使用那条下载链路**。更新器保留 SHA512 校验，禁用降级和差量下载，不在日志或 UI 输出完整凭证。

私有仓库的网页下载仍需 Gitee 登录。`1.0.0` 没有内置更新凭证，仓库恢复私有后需要先手动安装 `1.0.1`；后续具备鉴权的版本才能检查私有更新。

发布前递增稳定版本号，确保相应源码提交已推到 Gitee。以下操作才会上传：

```powershell
.\scripts\release.ps1 -EmbedCredentials -NotesFile .\release-notes.md
```

更新说明文件可省略；默认查询仓库默认分支，也可传 `-TargetCommitish <分支或提交>`。脚本先创建预发布 Release，上传 exe、blockmap 和 manifest，通过鉴权 API 回读 manifest，再提交必填的 tag/name/body 字段转为正式发布。失败项保留供检查，不自动删除或覆盖已有版本。源码推送与仓库可见性不会由发布脚本擅自修改。

当前更新只覆盖启动器，不是 Claude Code 升级按钮；首次环境安装仍依赖 Node 官方站点和 npm 源，不是离线包。

## 验证

`npm test` 使用 Node 内置测试工具：凭证和源校验、DeepSeek 环境覆盖、旧配置迁移、IPC 边界、私有附件 ID 解析、SHA512 清单、更新拒绝/超时和凭证脱敏，以及构建凭证与源码隔离。当前 16 项通过，包括普通首次启动自动安装、带内置凭证直接启动，以及安装失败时不启动并保持可修复。

已实查 DeepSeek 模型列表鉴权成功，包含 `deepseek-flash`，且用 Anthropic 格式完成了一次简短对话并得到 `OK`；私有 Gitee 附件 API下载成功，网页附件加 token 返回 403。`1.0.1` 已交叉构建，已验证包内凭证资源、源码归档不含凭证、DeepSeek 路由和清单哈希；还通过打包后的更新器查询了真实私有 Release 并解析了鉴权安装包下载地址。实际发布状态以 Release 为准。Windows 实机安装、DPAPI、交互式 Claude 对话和完整更新安装流程仍需验收；本机没有 Windows / PowerShell 运行环境。

参考：[DeepSeek Claude Code 配置](https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code/)、[Gitee 官方 API](https://gitee.com/api/v5/swagger_doc.json)。
