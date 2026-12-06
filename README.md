# Claude Code 一键启动器

Windows 10/11 x64 的 Electron 桌面启动器。`1.0.2` 不再内置 DeepSeek API Key：运行时弹窗引导用户获取自己的 Key，并在本机加密保存；之后自动准备 Node.js / Claude Code 环境，在工作目录打开 DeepSeek 对话。

## 首次运行与获取 Key

1. 打开程序，缺少 Key 时自动显示“设置 DeepSeek API Key”弹窗。
2. 点击“打开开发者平台”，在系统浏览器访问 [DeepSeek API Keys](https://platform.deepseek.com/api_keys)，登录或注册并创建 API Key，确认账户有可用 API 余额。
3. 复制 Key 到密码输入框，点击“保存并继续”。正常启动会继续安装缺失环境并启动对话；`--settings` 模式则回到设置页面。取消或按 Escape 不保存，也不会启动 Claude。
4. 后续从本机加密配置读取，无需每次重新填写。设置页的“更改密钥”按钮可重新打开弹窗。

密钥使用 Electron `safeStorage` / Windows DPAPI 保存到 `%APPDATA%/my-claude-launcher/settings.json`，不写入源码、安装包、日志或全局用户环境变量；仅通过子进程环境传给 Claude。DPAPI 不能保护已被同一 Windows 账户控制的机器。模型仍为 `deepseek-flash[1m]`，通过 `https://api.deepseek.com/anthropic` 接入。

`1.0.0/1.0.1` 没有标记密钥来源，无法可靠区分内置和用户自填的 Key；升级到 `1.0.2` 会要求重新确认一次，并保留工作目录、下载源。保存后使用用户来源标记，未来启动继续读取该 Key。

**发布新版本不会撤回旧包。旧 `1.0.1` 仍包含其内置 DeepSeek Key，需要发布者单独撤销旧 Key 或撤下旧包；程序不擅自删除历史版本。**

## 环境与设置

首次安装需要联网。已有可用 Node.js 22+ 时复用，否则下载官方 Windows ZIP，校验 SHA256 后安装到启动器私有目录；Claude Code 使用私有 npm prefix，不改系统 PATH，不需要管理员权限。

环境位于 `%APPDATA%/my-claude-launcher/env/`。每次启动验证真实命令，而不是只检查 flag。安装失败后可重试，不会假装已安装成功。启动器不绕过 Claude Code 自身的首次安全确认。

修复环境、修改工作目录或密钥时，在实际 exe 路径后加 `--settings`，例如：

```powershell
& "$env:LOCALAPPDATA\Programs\my-claude-launcher\My Claude Launcher.exe" --settings
```

卸载程序不主动删除用户密钥或私有环境，彻底清除前请先确认目录。

## 开发与打包

开发机使用 Node.js 22+：

```powershell
npm ci
npm test
npm start
npm run dist:win
```

普通构建不包含更新凭证。按当前分发要求保留 Gitee 自动更新凭证时，仅设置 `GITEE_TOKEN`，不再需要 `DEEPSEEK_API_KEY`：

```powershell
$env:GITEE_TOKEN = '你的 Gitee 更新凭证'
.\scripts\release.ps1 -PrepareOnly -EmbedCredentials
```

产物为 `dist/my-claude-launcher-1.0.2-setup.exe`、`.blockmap` 和 `latest.yml`。构建 helper 在源码外的临时目录生成仅包含 Gitee token 的资源，明确忽略旧的 `DEEPSEEK_API_KEY` 环境变量；源码和 git 历史不包含实际凭证。

**Gitee token 仍按发布者之前的要求内置在更新包中，可被提取并可能暴露仓库写权限；这不因 DeepSeek Key 改为运行时输入而消失。** 建议单独最小权限凭证。未签名安装包可能触发 SmartScreen，正式分发建议代码签名，不要要求用户关闭系统防护。

## Gitee 更新与发布

`launcher-config.json` 指定 `whl555/my-claude-launcher`，当前保持公开。更新器通过 Release / 附件 ID API 查询和下载，保留 SHA512 验证，禁用降级和差量下载；内置更新 token 的版本在未来恢复私有后仍可鉴权。网络失败不阻挡已有环境的对话启动。

发布前递增稳定版本号，并确保相应源码已推到 Gitee：

```powershell
.\scripts\release.ps1 -EmbedCredentials -NotesFile .\release-notes.md
```

更新说明文件可省略；默认使用仓库默认分支，也可指定 `-TargetCommitish`。脚本先创建预发布、上传 exe/blockmap/manifest、鉴权回读 manifest，再带必填 tag/name/body 字段转为正式发布。失败项保留供检查，不自动覆盖或删除已有附件，也不擅自修改仓库可见性。

当前更新只覆盖启动器，不是 Claude Code 升级按钮；首次安装不是离线流程。

## 验证边界

Node 内置测试覆盖：运行时 Key 校验、旧配置重新确认、加密保存/读取、取消和存储失败不启动、保存后安装与启动、固定开发者平台地址、弹窗/密码清理、私有更新/哈希/脱敏，以及构建不携带 DeepSeek Key。

2026-12-06 验证：22 项测试通过；在真实 Electron 窗口中验证自动弹窗、无效 Key 拒绝、取消和重开，未保存测试密钥。Windows 安装包已交叉构建，并实际解出包内资源确认没有此前的 DeepSeek Key，更新器仍能查询真实 Gitee Release。

macOS 可预览真实 Electron 弹窗并交叉构建 Windows 安装包；不能替代 Windows 实机验证。Windows 安装、DPAPI、交互式对话和完整更新安装仍需验收；以实际测试与 Release 状态为准，不把模拟测试当作实机验证。

参考：[DeepSeek Claude Code 配置](https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code/)、[Gitee 官方 API](https://gitee.com/api/v5/swagger_doc.json)。
