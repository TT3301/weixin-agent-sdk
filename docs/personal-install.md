# 个人部署笔记：在新设备上接入 Claude Code / agy

> 仅供自己在其它设备上重装时照着做，在 macOS 上实测过。不涉及升级 OpenClaw。

## 0. 通用前提

- Node.js >= 22（`node -v` 检查）。
- 微信登录信息默认保存在桥接项目自己的 `state/` 目录（`index.mjs` 在加载 SDK 前设置了 `OPENCLAW_STATE_DIR`），不使用 `~/.openclaw`，与 OpenClaw 完全无关，也不需要装或升级 OpenClaw。已显式设置 `OPENCLAW_STATE_DIR` 时以它为准。`state/` 含登录令牌，已在 .gitignore 中，勿提交。SDK 的日志仍写到系统临时目录下的 `openclaw/`（SDK 内写死，仅日志）。
- **同一个微信账号同一时间只能跑一个桥接**。从 Claude Code 切到 agy 前，先停掉前一个。
- 走的是非官方接口，建议用小号。
- 桥接进程必须一直运行。关终端、退出启动它的 App、休眠、断网都会断。要常驻见第 3 节。

## 1. Claude Code（无需写代码）

1. 确认**命令行版** Claude Code 已登录。桌面 App 的登录状态不共用，不登录会在微信里无回复，日志报 `Authentication required`。
   ```bash
   claude auth status          # 看 "loggedIn": true
   claude auth login           # 没登录就执行，浏览器里授权
   ```
2. 启动并扫码：
   ```bash
   npx weixin-acp claude-code
   ```
   首次会问 `Ok to proceed? (y)`，输入 y；安装依赖要一两分钟，之后终端显示二维码，用微信扫。
3. 验证：
   - 终端出现 `✅ 与微信连接成功！`、`monitor started`。
   - 微信里发一句话，日志出现 `[acp] prompt: "..."`，并收到回复。
4. 注意：
   - 日志里能看到 `permission: auto-approved`，即微信里的指令会自动批准 Claude Code 的工具权限，只让自己的号能对话。
   - Claude 的工作目录是启动命令时所在目录。
   - 重启后用保存的登录信息，不用重新扫码。登录过期时执行 `npx weixin-acp login`。

## 2. Antigravity CLI（agy）

agy 没有 `acp` 子命令，不能用 `weixin-acp`，用 `examples/agy-bridge`（基于 `agy --print --output-format json`）。

### 2.1 前置

```bash
agy --version
agy models                  # 查看可用模型 ID
```

- 让 agy 能读到自己的技能（`~/.agents/skills`）：
  ```bash
  ln -s ~/.agents/skills ~/.gemini/config/skills
  ```
  如果 `~/.gemini/config/skills` 已是真实目录，先改名备份再建链接，不要直接覆盖。
- 无头模式（`--print`）下遇到不在白名单的命令会被自动拒绝，微信里会提示 `RunCommand`。解决：把命令加进 `~/.gemini/antigravity-cli/settings.json` 的 `permissions.allow`，或给桥接加 `--dangerously-skip-permissions`（agy 将自动批准所有操作，慎用）。

### 2.2 安装

```bash
git clone https://github.com/TT3301/weixin-agent-sdk.git
cd weixin-agent-sdk/examples/agy-bridge
npm install

# 可选：读取老式 .xls 需要（.doc 用 macOS 自带 textutil）
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt

AGY_CWD=$HOME node index.mjs     # 首次会显示二维码，用微信扫
```

扫码成功后，微信里发一条消息，终端出现 `[agy] SUCCESS ...` 即接通。之后启动会自动复用登录（`isLoggedIn()`），不再扫码。

### 2.3 环境变量

| 变量 | 默认 | 说明 |
|------|------|------|
| `AGY_BIN` | `agy` | agy 可执行文件 |
| `AGY_CWD` | 当前目录 | agy 的工作目录 |
| `AGY_MODEL` | `gemini-3.8-flash-medium` | 模型 ID，`agy models` 可查 |
| `AGY_TIMEOUT` | `300s` | 单次回答最长等待 |
| `AGY_RETRY_WAITS` | `5,10,20,30,45` | agy 返回错误且无内容时的重试间隔（秒），逗号分隔，共重试几次就写几项 |

### 2.4 功能与用法

- **多轮对话**：按微信用户保存 agy 的 `conversation_id`（`sessions.json`），重启后延续上下文。
- **斜杠命令**（微信里发 `/help` 查看全部）。agy 的 `--print` 模式只支持一部分官方斜杠命令，所以分三类处理：
  - 桥接自己实现：`/new`（`/clear` `/reset`）开新对话；`/resume [会话ID]` 查看或切换会话；`/model [名称] [提示]` 查看或切换模型（带提示则只用该模型跑这一条，`default` 恢复默认）；`/effort low|medium|high` 在同系列模型里切换档位；`/add-dir <路径>` 增加工作目录；`/mcp`、`/plugin` 等同 `agy mcp`、`agy plugin` 子命令；`/send <路径>` 发文件。模型和工作目录按微信用户保存在 `prefs.json`。
  - 直接交给 agy（实测 print 模式可用）：`/agents` `/changelog` `/config` `/credits` `/hooks` `/permissions` `/skills` `/usage`，不影响对话上下文；`/plan` 等工作流命令交给 agy，保留会话上下文（除 `/plan` 外未逐个验证）。
  - 友好拒绝：TUI 交互命令（`/diff` `/tasks` `/context` `/rewind` `/fork` `/rename` 等）print 模式下不可用。`/logout` 被拦截，因为它会清掉令牌，而无头环境无法重新登录。
  - 注意：`/effort` 不是调用 `--effort`。实测现有模型里，Gemini、gpt-oss 的档位内置在模型名里，与 `--effort` 冲突；Claude 系列不支持 `--effort`。
- **发文件到微信**：
  - 微信里发 `/send /绝对路径/文件`，不经过 agy，直接发回。
  - 或对 agy 说"把某文件发给我"，它在回复里写 `[[SEND:路径]]`，桥接会发出。
  - agy 生成的图片、视频、音频若保存到 `outputs/`，桥接自动发出；音频按文件发送。
- **收到附件**：SDK 把附件存成无后缀 `.bin`。桥接会复制到 `inbox/`，保留原文件名或按 mime/文件头补后缀，再把路径交给 agy 读取（图片、PDF、docx、csv、json、txt、zip 实测可读）。
- **老格式**：`.xls` 用 `xlrd` 转文本，`.doc/.rtf/.odt` 用 `textutil` 转文本，再交给 agy，避免触发被拒绝的命令。
- **出错**：agy 返回错误且没有内容时，按 `AGY_RETRY_WAITS` 退避重试（默认共 5 次、约 110 秒）；仍失败就把错误原因发到微信。重试期间同一用户的后续消息会排队。

未验证：语音附件、`.ppt`、视频/音频生成。

### DSH 接入（可选）

1. 先安装并配置本机 DeepSeek Harness，建好用于微信任务的目录。如果希望会话在 Web 侧栏归组，先在 DSH Web 把同一个目录添加为工作区。
2. 在启动桥接的环境中设置下列变量。使用 launchd 时，把需要的变量加到 plist 的 `EnvironmentVariables`。

| 变量 | 用途 |
|---|---|
| `DSH_CWD` | 启用 `/dsh` 并指定新会话的绝对工作目录 |
| `DSH_BIN` | DSH CLI 路径，默认取 PATH 中的 `dsh` |
| `DSH_LAUNCHER` | 可选，现有管理脚本的绝对路径，桥接通过它执行 `<脚本> dsh headless`。设置后优先于 `DSH_BIN`，适用于需沿用脚本配置的 `DSH_HOME` 的安装 |
| `DSH_PATCH` | 可选，headless 配置补丁的绝对路径。可在此启用凭据服务并选择模型路由，凭据由 DSH 保管 |
| `DSH_LEGACY_CWD` | 仅用于迁移早期只保存会话 ID 的记录，值为这些旧会话原来的工作目录 |

3. 在相同环境里先用 `dsh headless --json "只回复 OK"` 验证模型和凭据。使用启动脚本或补丁时，带上对应脚本和 `--patch`。然后启动桥接，在微信发 `/dsh 只回复 OK`。

`/dsh <任务>` 支持文字及多轮接续，`/dsh new` 重置微信端的 DSH 上下文。已有会话按记录里的原目录继续执行。普通消息仍走 agy。

**将会话归入 Web 侧栏工作区**。在 DSH Web profile 的 `cordis.patch.yml` 现有 YAML 列表末尾追加以下配置，把两个绝对路径换成实际路径。插件和桥接应使用同一份示例目录及同一套 DSH 会话存储。添加后重启 DSH Web 和桥接。

```yaml
- insert:
    - id: weixin-clawbot-workspace
      name: /ABS/WEIXIN-AGY-BRIDGE/dsh-web-workspace.mjs
      config:
        workspacePath: /ABS/DSH-WORKSPACE
```

- `workspacePath` 使用 DSH Web 注册的实际目录路径，与 `DSH_CWD` 指向同一目录。插件通过 Web 进程的工作区注册服务登记微信会话。符合该目录的当前微信会话及后续新会话会在侧栏归组。
- 未加载插件时，DSH 仍可回复，会话可能显示为「未分组」。保持 DSH Web 与桥接使用同一用户可访问的状态目录。
- 实测组合为 macOS 上的 DSH `0.2.1-rc.2`。Web 归组依赖该版本的工作区插件接口，升级 DSH 后请重新验证。项目的 `state/`、部署凭据和使用中的本机 profile 补丁应留在本机。

## 3. 常驻运行（macOS launchd）

保存为 `~/Library/LaunchAgents/com.example.weixin-agy-bridge.plist`，把 `/ABS/...` 换成实际绝对路径（`which node` 查 node 路径）：

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.example.weixin-agy-bridge</string>
  <key>ProgramArguments</key>
  <array>
    <string>/opt/homebrew/bin/node</string>
    <string>/ABS/PATH/weixin-agent-sdk/examples/agy-bridge/index.mjs</string>
  </array>
  <key>WorkingDirectory</key><string>/ABS/PATH/weixin-agent-sdk/examples/agy-bridge</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
    <key>AGY_CWD</key><string>/ABS/WORK/DIR</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>/Users/YOU/Library/Logs/weixin-agy-bridge.log</string>
  <key>StandardErrorPath</key><string>/Users/YOU/Library/Logs/weixin-agy-bridge.log</string>
</dict>
</plist>
```

**先在终端手动跑一次 `node index.mjs` 完成扫码**，再加载服务（launchd 里无法扫码）：

```bash
plutil -lint ~/Library/LaunchAgents/com.example.weixin-agy-bridge.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.example.weixin-agy-bridge.plist
launchctl list | grep weixin-agy                       # 第一列是进程号即在运行
tail -f ~/Library/Logs/weixin-agy-bridge.log

launchctl kickstart -k gui/$(id -u)/com.example.weixin-agy-bridge   # 重启（只改了 index.mjs）
launchctl bootout gui/$(id -u)/com.example.weixin-agy-bridge        # 停止并卸载
```

- 它是用户级 LaunchAgent：登录桌面后才会启动。开机后要自动运行，需开启自动登录。
- 改了 plist 要先 `bootout` 再 `bootstrap`。
- 脚本或工作目录在外置硬盘上时，开机时硬盘没挂载会启动失败，之后每 30 秒自动重试。
- 日志出现 `session expired (errcode -14)` 表示微信登录失效：先 `bootout`，手动 `node index.mjs` 重新扫码，再 `bootstrap`。

## 3b. 常驻运行（Windows 计划任务，已在 Windows 11 实测）

要点：agy 的登录凭据只有在**桌面登录会话**里才读得到。通过 SSH、系统服务或"不管用户是否登录都运行"的任务启动，agy 会报 `authentication failed or timed out`。所以必须用**仅交互**的计划任务（`/IT`）。

1. 部署：把 `index.mjs commands.mjs attach.mjs package.json` 和 `windows/run.cmd run.vbs` 放到 `C:\Users\<用户>\weixin-agy-bridge\`（`run.cmd`、`run.vbs` 里的路径按实际修改），`npm install`。Windows 下 `.xls/.doc` 的预转换（xlrd、textutil）不可用，会跳过，不影响其它格式。
2. agy 先在本机桌面终端运行 `agy` 完成登录。
3. 先手动 `node index.mjs` 扫码一次（需要能看到终端的二维码）。若只能远程操作：用同样的 `/IT` 任务运行一个只调用 SDK `login()` 的脚本，把输出重定向到日志文件，从日志里取字符二维码扫码。
4. 创建登录自启任务（`run.vbs` 用 `wscript //B` 隐藏窗口，不弹 cmd/powershell）：

```bat
schtasks /Create /TN weixin-agy-bridge /TR "wscript.exe //B C:\Users\<用户>\weixin-agy-bridge\run.vbs" /SC ONLOGON /DELAY 0000:20 /IT /RL LIMITED /F
schtasks /Run /TN weixin-agy-bridge
```

5. 日志在 `weixin-agy-bridge\bridge.log`。重启桥接要同时杀掉旧 node 进程（`schtasks /End` 只结束 cmd，不一定带走 node）：按命令行含 `index.mjs` 筛选后 `Stop-Process`，再 `schtasks /Run`。**不要** `taskkill /IM node.exe`，会误杀其它 node 程序。
6. 开机自启依赖"自动登录"：未开启时，重启后停在登录界面，桥接不会运行。开启方法：运行 `netplwiz`，取消勾选"要使用本计算机，用户必须输入用户名和密码"。

## 4. 排错速查

| 现象 | 原因 / 处理 |
|------|-------------|
| 微信无回复，日志 `Authentication required` | 命令行版 Claude Code 未登录：`claude auth login` |
| 微信提示 `agy 有操作被拒绝：RunCommand` | 无头模式拒绝了不在白名单的命令，见 2.1 |
| 日志 `API error ... EOF` | agy 访问后端的偶发网络错误，桥接会自动重试 |
| 微信提示 `authentication failed or timed out`，agy 日志里 `token refresh failed ... oauth2.googleapis.com/token: EOF` | 登录没失效，是令牌（每小时过期）刷新时连 Google 偶发断连；桥接会退避重试，仍失败就稍后重发。看 `~/.gemini/antigravity-cli/log/` 下对应时间的单次运行日志确认 |
| 每次启动都要扫码 | SDK 的 `login()` 不复用登录，应写 `if (!isLoggedIn()) await login()`（示例已包含） |
| 微信里发斜杠命令报 `... is not available in print mode` | agy 的 print 模式不支持该命令；桥接已对常见命令做了处理，其余见 `/help` 的"不可用"列表 |
| 日志里耗时越来越大 | `duration_seconds` 是整个 agy 会话的累计耗时，不是单条耗时 |
| agy 看不到自己的技能 | 缺 `~/.gemini/config/skills` 软链接，见 2.1 |
| Windows 上通过 SSH 运行 agy 报 `authentication failed or timed out` | 凭据只在桌面会话可读，改用 3b 的仅交互计划任务 |
