# Claude Code 一键启动器

Windows 10/11 x64 的 Electron 桌面启动器。首次运行安装 Node.js 22 和 Claude Code，保存用户提供的 Anthropic API Key；此后双击桌面图标，在选定目录打开独立 PowerShell 终端进入 Claude 对话。

## 开发与打包

开发机使用 Node.js 22+。打包和最终验收推荐 Windows x64：

```powershell
npm ci
npm test
npm start
npm run dist:win
```

下载 Electron 受限时，可在当前 PowerShell 会话设置镜像后重新安装；不要关闭 TLS 校验：

```powershell
$env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
npm install
```

`dist/` 包含 `my-claude-launcher-1.0.0-setup.exe`、对应 `.blockmap` 和 `latest.yml`。安装程序自动创建桌面和开始菜单快捷方式。`npm start` 默认打开设置向导；macOS/Linux 只能预览界面和跑 JavaScript 测试，不能执行 Windows 安装/启动逻辑。未签名安装包可能触发 SmartScreen；正式分发请使用代码签名，不要指引用户关闭系统防护。

## 用户使用

1. 安装启动器，首次打开填写 API Key。可选择 npm 官方源或 npmmirror，选择 Claude 的工作目录。
2. 点击“安装并保存配置”。已有可用 Node.js 22+ 时复用，否则下载 Node 官方 Windows ZIP，校验官方 SHA256 后放入启动器私有目录；Claude 同样安装在私有 npm prefix 中。
3. 点击“进入 Claude 对话”。后续双击图标自动检查环境和启动器更新，然后打开终端；发现更新时询问是否下载，下载后再次询问是否安装。

密钥由 Electron `safeStorage` 使用 Windows DPAPI 加密，保存在 `%APPDATA%/my-claude-launcher/settings.json`，只向启动的 Claude 进程注入 `ANTHROPIC_API_KEY`，不修改全局用户环境变量。API Key 需要有效账户及额度；启动器不代办账户或绕过 Claude 的首次安全确认。DPAPI 不能保护已被同一 Windows 账户控制的机器。不要把已保存的设置文件当作跨账户可迁移的配置。

环境位于 `%APPDATA%/my-claude-launcher/env/`，不需要管理员权限、不依赖永久 PATH 刷新。每次启动检查真实版本与命令，不以 flag 文件判定成功；安装失败可以重试。卸载启动器不会主动删除用户密钥和私有环境，如需彻底清除，先确认上述目录后手动删除。

重新配置或修复时运行：

```powershell
& "$env:LOCALAPPDATA\Programs\my-claude-launcher\My Claude Launcher.exe" --settings
```

如果安装位置不同，从桌面快捷方式属性找到实际 exe 路径并添加 `--settings`。`scripts/launch.bat` 也可供外部调用，但必须先设置有效的 `MY_CLAUDE_COMMAND` 和 Node PATH；应用自身用 PowerShell 直接调用程序，避免 CMD 路径二次展开。

## Gitee 自动更新与发布

1. 当前源码仓库是私有的 `whl555/my-claude-launcher`，已填写 `launcher-config.json`。当前更新实现使用匿名 Gitee API，**不能访问私有 Release**；等单独的最小权限更新凭证确认后再接鉴权，不内置发布 token。若要直接使用当前的匿名更新实现，更新附件必须放在公开仓库。配置示例：

```json
{ "giteeRepo": "你的用户名/my-claude-launcher" }
```

2. 打包前配置仓库。留空表示关闭更新；发布脚本拒绝未配置或不匹配的仓库。`electron-builder.yml` 的 publish 项只用于生成 `latest.yml`，运行时通过 Gitee API 解析真正的 Release 附件目录，不把 `latest` 当成特殊版本标签。
3. 每次发布递增 `package.json` 的稳定版本号 `x.y.z`。在 Windows PowerShell 中显式执行以下脚本才会上传；`GITEE_TOKEN` 仅用于发布，不打包到客户端：

```powershell
$env:GITEE_TOKEN = '你的发布 token'
.\scripts\release.ps1 -NotesFile .\release-notes.md
```

`release-notes.md` 是发布者自行创建的更新说明，也可不传 `-NotesFile`。脚本默认查询仓库默认分支，也可传 `-TargetCommitish <分支或提交>`；这不提交或推送本地源码，请先确保目标提交已在 Gitee。

仅构建、检查产物，不发布：

```powershell
.\scripts\release.ps1 -PrepareOnly
```

脚本打包后创建 `v<版本>` 的预发布 Release，按 exe、blockmap、latest.yml 顺序以 multipart `file` 字段上传，确认附件目录兼容 generic provider 并回读 manifest，最后改成正式发布。客户端不会安装预发布或未上传完整的版本；网络失败不阻挡 Claude 启动。上传途中失败时预发布项保留供检查，不自动删除/覆盖已有版本。再次尝试前到 Gitee 检查，避免重复版本；实际附件额度、限流及单文件上限以自己的 Gitee 账户为准。

客户端更新检查针对**启动器**，不是 Claude Code 包更新。安装器仅在缺失或验证失败时安装/修复 Claude；本版没有独立的 Claude 升级按钮。首次环境安装仍依赖 Node 官方站点与所选 npm 源能连通；不是离线安装包。

## 验证范围

`npm test` 使用 Node 内置测试工具，覆盖密钥/源校验、真实环境状态解析、PATH/凭据冲突、更新地址信任边界、更新失败/拒绝下载，以及模拟 Electron 安装完成后的可启动状态和 IPC 子 frame 拒绝。

2026-12-05 本机验证：6 项测试全部通过，所有 JavaScript 文件通过 `node --check`，打包 YAML 通过已安装 electron-builder 的配置 schema 校验。已生成 `package-lock.json`；普通依赖已安装，但 Electron 二进制下载失败（官方下载报 `TypeError: fetch failed`，镜像下载未完成后停止），因此没有完成 Electron GUI 烟测，也没有生成 Windows exe。在网络可用的开发机执行 `npm ci` 会重新执行下载脚本；本次为了生成锁文件使用的 `--ignore-scripts` 不应沿用到正常安装。

Windows 实机验收仍需检查：全新机器安装、已装 Node/损坏 Claude 修复、用户名和工作目录带空格/中文、无效 API Key、断网失败与重试、DPAPI 保存/重启读取，以及 Gitee 两个连续版本的上传/下载/重启更新。本机没有 PowerShell/Wine，因此 PowerShell 脚本运行和 Windows 打包均未验证；没有真实 token 时，不应把 API 文档核对或模拟测试当作发布成功。

参考：[Claude 安装要求](https://code.claude.com/docs/en/setup)、[Gitee 官方 API 定义](https://gitee.com/api/v5/swagger_doc.json)。
