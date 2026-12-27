# dsh-plugin-ssh-workspace

[English](README.en.md) | 中文

给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 加上**通用的 SSH 远程工作区**：从当前用户的 OpenSSH 配置里动态发现主机，也可以手动输入地址或 `ssh` 命令添加主机；先测试连接，再把远端主机上的文件夹添加为工作区。DSH 0.4 起在该远程工作区中新建会话即可，文件工具、POSIX `bash`、Windows 远端 PowerShell 与 `run_code` 通过 SSH 在远端主机上运行，使用**远端主机自己的 PATH、Python/venv 与工具链**；会话日志、大模型与界面仍留在本机。

![图标](icon.svg)

## 适用 DSH 版本

| 插件版本 | 声明的 `engines.dsh` | 说明 |
|---|---|---|
| **0.4.0（当前）** | `>=0.4.0-rc.1 <0.5.0-0` | 已按 DSH 0.4 的 `exec-host-policy` / 远程工作区流程迁移；在 `0.4.0-rc.1` 上安装并重载成功。只用于 DSH 0.4.x |
| 0.3.0（历史标签） | `^0.3.0-rc.5` | 用于 DSH 0.3.x：使用旧的 `tool-exec-host` 与新建会话选项，**不能**在 DSH 0.4.x 上加载 |

`engines.dsh` 存在时由它单独决定兼容性。DSH 0.4 的 API 与界面工作区流程和 0.3 不兼容，因此 0.4.0 是独立迁移版本，没有用一个宽松范围伪装同时支持 0.3 与 0.4。

## 特性

| 能力 | 说明 |
|---|---|
| 动态读取 SSH 配置 | 自动发现当前用户 `~/.ssh/config`（含 `Include`）里的全部具体 `Host` 别名，不写死任何主机；配置变化被监视并自动热更新到可用主机列表 |
| 手动输入地址 | `user@host`、`user@host:端口`、`ssh://user@host:端口`、`[IPv6]:端口`、裸主机名 |
| 手动输入命令 | `ssh -p 2222 -i ~/.ssh/id_ed25519 -l dev -J bastion -o ServerAliveInterval=30 dev@host`；支持 `-p`、`-i`、`-l`、`-J`、`-o`、`-4/-6`、`-A`、`-C` 等常用选项 |
| 连接检测 / 校验 | 先做真实 OpenSSH 非交互探测（BatchMode，拿平台 / 架构 / 主目录 / 延迟），保存后自动走官方执行主机注册表做 DSH 守护进程级校验（会准备远端受管 Node 与守护进程） |
| 不改用户配置 | 手动主机写入 `$DSH_HOME/dsh-plugin-ssh-workspace/ssh_config`（含 `manual-hosts.json`），托管文件以 `Include` 合并用户原配置；原文件永远不被修改 |
| 远程工作区界面（DSH 0.4） | 复用官方 `client-ui-exec-host` 的「添加其他机器上的文件夹」工作区流程、主机选择与目录浏览器；该工作区中的新会话把工具调用路由到远端目录 |
| 远程 POSIX shell（v0.2.0） | Windows 默认只有本机 `pwsh` 时，自动补挂同一 DSH 安装里的官方 `bash` 工具：选择远端后 `bash` 在远端执行 `/usr/bin/env bash -c …`，调用的是远端 `python3`、远端 venv、远端 PATH 与 `/` 路径；模型上下文明确告知当前是远端 POSIX 主机 |
| 桌面版兼容 | 宿主侧自动处理 Electron 内置 V8 与官方 Node 的序列化版本差异，远端无需预装 Node、垫片或包装器 |

交互模型参考了成熟方案：[Claude Desktop 的 SSH 工作阶段](https://code.claude.com/docs/zh-TW/desktop-ssh)（输入 `~/.ssh/config` 名称、`user@hostname` 或只设端口/用户/密钥的 `ssh` 命令，再 Test connection）以及 [VS Code Remote-SSH](https://code.visualstudio.com/docs/remote/ssh)（从 SSH 配置添加、验证后再连接）。

## 安装

> ⚠️ **装完必须启用**：`dsh plugin add` 只把包装进 profile，不会自动加入 `dsh.profile.bundles`。装好后到 **设置 → 插件** 打开 `dsh-plugin-ssh-workspace` 的开关（官方插件管理器 / `plugin_manager` 工具会替你做这一步）。

### 方式一：GitHub（推荐）

```bash
dsh plugin --profile <profile> add "github:MerlinShieh/dsh-plugin-ssh-workspace"
```

### 方式二：Release tarball（离线 / 内网）

```bash
dsh plugin --profile <profile> add https://github.com/MerlinShieh/dsh-plugin-ssh-workspace/releases/download/v0.4.0/dsh-plugin-ssh-workspace-0.4.0.tgz
```

### 方式三：官方桌面版（设置页）

官方桌面版独占 `desktop` profile：请在 **设置 → 插件 → 添加插件** 填入上面任一种安装源（或本地目录），再打开组合包开关。也可以直接使用 `plugin_manager` 的 `install_bundle`。

### 方式四：本地路径（开发迭代）

```powershell
pnpm add file:D:\path\to\dsh-plugin-ssh-workspace
```

本地 `file:` 是快照；本插件通过 `plugin_manager install_bundle` 安装时是链接目录，修改源码后到插件页停用再启用会重新加载并触发热重组合（宿主 `lib/index.js` 改动可能需要重启应用）。

> npm 包尚未发布；当前公开安装方式是 GitHub 与 Release tarball。

## 使用

### 1. 管理主机：设置 → SSH 工作区 / SSH workspaces

- **可用主机**：列出 `~/.ssh/config` 动态发现的主机（来源标记「来自 ~/.ssh/config」）与手动添加的主机（标记「手动添加」）。每台主机都有**检测连接**按钮。
- **手动添加 SSH 主机**：输入地址或 `ssh` 命令，可选填别名（默认由主机名推导并自动去重）。点 **检测连接** 只做草稿校验、不保存；点 **保存并启用** 会先通过同样的 SSH 探测，成功后写入手动主机文件与托管配置，等待官方发现提供方注册出 `ssh-<别名>`，界面随后自动执行 DSH 执行守护进程校验。
- **删除**（仅手动主机）：从托管配置移除；来自 `~/.ssh/config` 的主机只能通过修改原文件删除，本插件不会动它。
- 外部编辑器修改 `~/.ssh/config` 或其 Include 文件后，主机菜单与设置列表会自动更新；也可以点「刷新列表」。

示例输入：

```text
mac
dev@build.example.com
dev@192.168.1.20:2222
ssh://dev@build.example.com:2200
ssh -p 2222 -i ~/.ssh/id_ed25519 dev@build.example.com
ssh -J jump@bastion -o ServerAliveInterval=30 dev@internal.example.com
```

不支持把任意选项直接写在输入里（例如 `-x` 会明确报错）；其他复杂选项（`ProxyCommand`、端口转发等）请写进 `~/.ssh/config` 的 Host 块，然后直接输入该别名。

### 2. 添加远程工作区并创建会话（DSH 0.4 新流程）

DSH 0.4 已移除新建会话输入框里的 `remote-exec-host` 选项；**主机上的文件夹作为工作区**：

1. 打开侧边栏 **工作区** 分区。
2. 点击 **添加其他机器上的文件夹**（紧接在 **添加工作区** 之后的按钮）。
3. 如果注册了多台执行主机，选择目标主机；在目录浏览器中选中远程项目目录并确认。
4. 在新出现的远程工作区中新建会话。支持执行主机的工具（`read`、`write`、`edit`、`apply_patch`、`glob`、`grep`、非持久 `bash`、`remote_powershell`、`run_code` 等）在该工作区所属的主机与目录中运行；会话的工作区控件会标出主机。
5. 要使用本机，请在普通本地工作区中新建会话。DSH 0.4 的本地工作区不能再让已有会话切换主机，也不能在首条消息前切换或清除会话主机。`pwsh` 与持久 shell 不是远端感知工具，详见下一节。

### 跨平台 Shell 工具的实际边界

- **内置 `grep` / `glob` 不依赖本机 `grep`**：它们是 DSH 的工具，运行在远端执行守护进程里。官方 `dsh-exec-host-ssh` 会为远端平台自动准备 ripgrep（实测 macOS x64 为 `~/.cache/dsh/daemon/rg-1.18.0-darwin-x64`），因此 Windows 本机没有 `grep` / `rg` 也不影响。匹配规则、路径分隔符与大小写行为跟随远端文件系统。
- **`bash` 工具是远端感知的，但有条件**：官方 `dsh-tool-bash` 说明，远程调用执行 `/usr/bin/env bash -c <command>`，仅支持 POSIX 远端（原生 Windows 远端报 `REMOTE_SHELL_UNSUPPORTED`）。远程调用没有流式/部分输出，只在命令结束后返回输出尾部且不写 spill 文件；超时不会转后台；有 jobs 注册表时才支持 `run_in_background`。
- **`pwsh` 和持久 shell 只在本机运行**：官方 `dsh-tool-pwsh` 与 `dsh-tool-bash` 文档都写明，`pwsh`、`dsh-tool-bash-persistent`、`dsh-tool-pwsh-persistent` 在非本地执行主机上的调用会以 `HOST_UNSUPPORTED` 失败。Windows 上的 DSH 会话通常只给模型暴露本机 `pwsh` 工具。
- **v0.2.0 起在 Windows 上自动补挂官方非持久 `bash` 工具**（来自同一 DSH 安装的 `@deepseek-ai/dsh-tool-bash`，不下载额外运行时）。插件注入远端平台上下文：选中远端工作区后，模型看到所属主机名、远端目录、远端平台语义，知道 `bash` 的 PATH、Python、venv、编译器和路径都是远端的。Windows 本机若误调 `bash`，防护会拒绝并提示使用 `pwsh`，不会把 Bash 命令交给本机 PowerShell；在远端误调 `pwsh` 也会得到明确提示。
- 因此在 **Windows 本机 → macOS 远端** 下：

  ```python
  # 模型调用 bash；实际在远端执行，解释器与依赖都来自远端
  bash(command="which python3 && python3 --version")
  bash(command="/Users/me/project/.venv/bin/python -m pytest -q", workdir="/Users/me/project")
  ```

  第一行实测得到远端 `/usr/bin/python3` 与 Python 3.9.6，而不是 Windows 解释器；项目若用其他 conda/venv，直接使用远端绝对路径或先 `source` 远端环境脚本。`read`/`write`/`edit` 等文件工具的相对路径也解析在所选远端目录。
- 在远端 `bash` 里手写的 `grep`、`sed`、`awk`、`find` 等是**远端操作系统里的程序**，遵循远端方言：macOS 自带 BSD `grep` / `sed`，与 GNU 版本在部分参数上不同（例如 BSD `grep` 通常没有 `-P`）。Windows 的 PowerShell cmdlet 与 `findstr` 不能直接用于远端；优先用 DSH 的 `grep` / `glob` 工具或可移植的 POSIX 写法。

### v0.3.0：跨系统双向支持

- **平台自适应探测**：SSH 探测先运行 POSIX 命令（`printf` / `uname` / `$HOME`）；如果已连通但远端命令失败，再回退到 `powershell.exe -EncodedCommand` 探测，读取 `COMPUTERNAME`、`OSVersion`、`PROCESSOR_ARCHITECTURE`、`USERPROFILE`，识别 `win32` / x64 / arm64 / ia32。认证、DNS、拒绝连接、主机密钥与超时错误不会误触发回退。
- **按远端平台切换模型上下文**：执行主机第一次被选中时后台调用 `capabilities()` 获取真实平台并缓存。平台为 macOS/Linux 时提示使用 `bash`、POSIX 路径与 `<venv>/bin/python`；平台为 Windows 时提示使用 `remote_powershell`、`C:\...` 路径、`$env:NAME` 与 `<venv>\Scripts\python.exe`；平台未知时在同一请求中同时说明两套规则，下一次请求即使用精确平台。不会再假设所有远端都是 POSIX。
- **Windows 远端 PowerShell 工具**：新增 `remote_powershell`（`lib/remote-powershell.js`），在选中的 Windows 远端 daemon 中运行 `powershell.exe -NoLogo -NoProfile -NonInteractive -Command …`（不可用时回退 `pwsh.exe`）。因此 macOS/Linux 本机 → Windows 远端、Windows 本机 → 另一台 Windows 远端都有远端 shell 入口。仅支持前台执行；`workdir` 相对远端目录解析；要求会话为完全权限（Windows 远端 daemon 无沙箱 runner）；若选中的是 POSIX 远端会明确提示改用 `bash`。
- macOS/Linux 本机 → macOS/Linux 远端继续使用 DSH 官方自带 `bash`；Windows 本机 → macOS/Linux 远端继续使用 v0.2.0 补挂的官方 `bash`。本插件在非 Windows 本机不重复挂载 `bash`。
- **验证边界**：平台自适应探测与 macOS 回归已在本机实测通过；`remote_powershell` 已通过插件挂载与语法/测试检查，但当前环境没有可登录的 Windows OpenSSH 服务端，也未持有真实 Mac/Linux 本机用于连接 Windows 远端，因此 Windows 远端的真实握手/PowerShell 执行尚未现场实测。这是待验证项，不应视为已通过。

## 连接检测与校验流程

1. **解析输入（不发网络请求）**：地址与 `ssh` 命令被解析成结构化字段，只翻译成受控的 OpenSSH Host 块；原始字符串不会交给 shell 执行。别名、端口、选项名与配置值都有白名单/换行注入校验。
2. **SSH 草稿探测**：把候选 Host 块写进临时配置（也 Include 用户配置，以便跳板别名等可用），执行真实 `ssh -F <临时配置> -T -o BatchMode=yes -o NumberOfPasswordPrompts=0 -o ConnectTimeout=… -o ConnectionAttempts=1 -- <别名> <探测命令>`，读取主机名、`uname -s/-m` 与 `$HOME`，返回延迟与远端平台；临时目录总是被清理。
3. **保存并等待注册**：手动记录原子写入 `manual-hosts.json` 并重建托管 `ssh_config`；官方发现提供方监视到变化后，把 `ssh-<别名>` 注册进执行主机注册表。
4. **DSH 守护进程校验**：对已注册主机调用官方 `execHosts.capabilities()`。首次会下载并校验远端受管 Node 24.22.3、安装执行守护进程与 ripgrep（可观察耗时约 3 秒），返回远端平台、主目录与沙箱能力。**只有这一步成功，界面才显示「已连接并通过 DSH 校验」。**

失败分阶段给出可操作的中文说明：`输入校验`、`SSH 连接`、`DSH 执行主机校验`、`主机注册` 或 `请求`；SSH 失败分为 DNS、拒绝连接、超时、网络不可达、认证失败、主机密钥未信任/已变化、连接被远端关闭等，并展示原始 stderr（自动处理 Windows 中文系统的 GBK 输出）。

### 主机密钥与认证

- 使用本机 OpenSSH 客户端，认证沿用密钥、`ssh-agent`、`~/.ssh/config`、`ProxyJump` 等；**不支持密码或交互式键盘输入**（DSH 以非交互方式启动 ssh），请使用密钥或 agent。
- 主机密钥必须已经在 `known_hosts` 中。未知主机或密钥变化会在检测时明确提示：先在终端运行一次 `ssh <别名>` 核对指纹并信任；**密钥已变化时不要贸然覆盖**，先确认远端是否重装或存在中间人风险。本版本暂未提供设置页内的首次指纹确认弹窗。

## 工作原理与兼容性

`cordis.patch.yml` 插入：

| 行 id | 包 | 作用 |
|---|---|---|
| `ssh-workspace-host` | 本插件 `lib/index.js` | 设置页 API、主机解析与校验、托管配置、V8 帧兼容 |
| `exec-host` | `@deepseek-ai/dsh-exec-host` | 执行主机注册表与远程守护进程连接 |
| `exec-host-ssh-config` | `@deepseek-ai/dsh-exec-host-ssh-config` | 监视托管配置及用户配置，动态注册 / 移除 SSH 主机 |
| `exec-host-policy` | `@deepseek-ai/dsh-exec-host-policy` | DSH 0.4 中由 `tool-exec-host` 改名：限制会话可用的执行主机并路由工具调用；旧 `allowHostSwitch` 配置已移除 |
| `ssh-workspace-bash` | `@deepseek-ai/dsh-tool-bash` | 仅在 Windows 上启用，提供远端感知的非持久 `bash` 工具及其 `bash -c` 执行语义；POSIX 主机已有该工具时不重复挂载 |
| `client-ui-exec-host` | `@deepseek-ai/dsh-client-ui-exec-host` | 远程工作区（「添加其他机器上的文件夹」）、主机选择、目录浏览器与环境面板行；按 DSH 0.4 要求配置 `workspaces` 目录 |

本插件自己的 `systemPrompt.context` 通过 DSH 0.4 的 `ctx.execHostPolicy.currentHost(agent.session)` 读取会话当前主机：本机返回 `{ kind: 'local' }` 时不注入；远程工作区返回 `{ kind: 'exec-host', id, cwd }` 时按真实平台说明 POSIX 或 Windows 的路径、PATH 与 Python/venv 规则，以及 `bash` / `remote_powershell` / 本地 `pwsh` 的正确使用边界。

**Electron 与官方 Node 的 V8 兼容**：DSH Desktop 0.3.0-rc.5 的 Electron 44.11.5 内置 Node 报 `v24.22.3`，但 V8 15.2 的 `node:v8` 序列化帧头是 `ff 10`（格式 16）；官方 Node 24.22.3 / 26.13.1 的 V8 是 13.6 / 14.6，帧头为 `ff 0f`（格式 15）。执行主机协议直接序列化每帧，旧 V8 会报 `invalid or unsupported version`。`lib/v8-compat.js` 在**宿主进程**检测到原生格式 16 时把 `serialize` 输出的头字节降为 15 并 `syncBuiltinESMExports()`（宿主能原生读旧格式回包）。实测宿主生成的格式 16 载荷改头后可被官方 Node 24/26 反序列化，覆盖普通对象、数组、Map/Set、Date、Error、RegExp、ArrayBuffer/Uint8Array 等协议数据。因此**不需要**在远端部署垫片、包装器，也不需要修改 DSH 安装文件。其他原生格式不处理；未来 DSH / Node 版本变化时需要重新验证。

## 安全模型

- 设置页 RPC 只挂在回环（或 `webRuntime.trustedHosts` 声明的权威）Host 上，要求同源浏览器标记、`POST`、`content-type: application/json` 且请求体上限 32 KiB——与 `dsh-plugin-restart-control` 相同的防 DNS-rebinding / 跨站请求栅栏。这不是用户身份认证。
- 插件只写入 `$DSH_HOME/dsh-plugin-ssh-workspace/` 下的两个文件；**从不读写 `~/.ssh/config`**（只把它 Include 进托管配置）。`manual-hosts.json` 不保存密码、token 或私钥内容。
- `-o Key=Value` 作为 OpenSSH 配置交给本机 `ssh`；`ProxyCommand` 之类的选项会执行本地命令。只添加你信任的主机与选项。API 校验会拒绝换行/NUL 注入与不合法关键字、别名。
- 删除手动主机只改托管配置，不会删除远端目录或远端 `~/.cache/dsh` 缓存。

## 已知限制

- **POSIX 远端已实测；Windows 远端的代码路径已实现但尚未现场实测。** 官方执行主机组件支持原生 Windows 远端 PowerShell 场景；v0.3.0 增加了自适应探测、平台上下文与 `remote_powershell` 工具，但当前环境缺少可登录的 Windows SSH 目标与 Mac/Linux 本机，需要在真实组合上继续验证握手、Node 引导与 PowerShell 执行。
- **文件树、终端、diff 面板仍显示本机内容**；会话日志、模型与 Web 界面始终在本机。只有支持执行主机的工具会运行在远端；`pwsh`、持久 shell 与其他非远端感知工具以 `HOST_UNSUPPORTED` 失败，可切回本机。Windows 上补挂的 `bash` 只用于远端 POSIX 主机（本地调用被防护拒绝，请用 `pwsh`）。
- 每个会话只在一台执行主机上运行；用过 worktree 插件的会话不能再切换主机；子 Agent 从本机开始。
- 在**工作区内修改**或**仅可查看**权限模式下，远端需要可用的沙箱运行器（Linux 上如 `bwrap`），否则远端命令会失败；**完全权限**才能无约束运行。实测 macOS 远端报告的 `sandbox.runners` 为空，因此在该主机上跑远端命令需使用完全权限（由用户决定）；文件工具仍受守护进程自身路径约束。
- 手动主机在 DSH 0.4 的「添加其他机器上的文件夹」主机选择中显示为别名（默认由主机名生成）；当前不能在界面里编辑已保存的手动主机，请删除后重新添加。
- 官方执行主机组件在 DSH 0.4.0-rc.1 中仍是实验能力；宿主版本或协议升级可能要求本插件适配。本插件的 0.4.0 版本只在 `0.4.0-rc.1` 上验证过，未声称支持未来 0.5.x。
- **未经真实点击验证的部分**：自动化验证覆盖了设置项注册、后端全流程与远端执行；桌面窗口的真实鼠标点击 / 截图未在本轮自动完成，界面呈现请以打开设置页为准。

## DSH 0.4.0-rc.1 迁移验证（2026-12-27）

- 运行时 `Runtime.getVersion` 返回 `0.4.0-rc.1`；官方升级指南 `v0.3.0-rc.3/exec-host-policy-rename` 与 `exec-host-workspaces` 已核对。
- 将 `cordis.patch.yml` 的 `@deepseek-ai/dsh-tool-exec-host` / `tool-exec-host` 替换为 `@deepseek-ai/dsh-exec-host-policy` / `exec-host-policy`，移除已删除的 `allowHostSwitch`，并为 `client-ui-exec-host` 增加 `workspaces: !!js dshPath('data', 'client-ui-exec-host', 'workspaces')`。
- `lib/index.js` 的 `inject` 改为 `execHostPolicy`；上下文回调改用 `ctx.execHostPolicy.currentHost(agent.session)` 与 `kind === 'exec-host'` / `id` / `cwd`。其余用到的 `execHosts.define/list/handle/capabilities`、`execution.host`、`systemPrompt.context`、`tools.guard` 等接口在 0.4.0-rc.1 核对仍在。
- `plugin_manager set_bundle('dsh-plugin-ssh-workspace', enabled=true)` 返回 `application: applied`、`warnings: []`；`list_bundles` 显示版本 `0.4.0`、`enabled: true`，行包含 `ssh-workspace-host`、`exec-host`、`exec-host-ssh-config`、`exec-host-policy`、`ssh-workspace-bash`、`client-ui-exec-host`；`cordis_inspect` 显示设置槽位 `settings.section` 的 `ssh-workspace` 与 `restart-control` 均为 `active`。未在真实 GUI 中点击远程工作区流程或重跑远端工具调用，这些仍属于待现场确认项。旧 0.3.0 验证记录保留如下作为历史。

## 历史验证记录（DSH 0.3.0-rc.5，2026-12-26）

- 环境：DSH Desktop `0.3.0-rc.5`（Electron 44.11.5），本地 Windows；远端局域网 macOS x86_64（`Darwin 25.6.0`，OpenSSH 别名 `mac`）。
- `plugin_manager install_bundle` 返回 `application: applied`；`cordis_inspect` 显示设置槽位 `settings.section` 的 `ssh-workspace`（order 65）已激活，新建会话选项 `remote-exec-host` 已激活。
- 动态发现：宿主 `snapshot()` 返回 `reims-macos`、`mac` 两台来自 `ssh-config` 的主机（均为当前 `~/.ssh/config` 中的具体 Host）；托管配置 `ssh -F … -G mac` 正确解析出用户 merlin、主机名、端口、密钥和 `known_hosts`。
- 有效主机校验：`testRegisteredHost('ssh-mac')` 返回 `status: ok, stage: dsh`、`platform: darwin`、主目录与沙箱能力；SSH 探测约 250 ms，守护进程校验约 3.1 s。
- 无效主机校验：`reims-macos`（端口未监听）返回 `stage: ssh, code: refused` 及中文提示 + 原始错误；草稿 `ssh -x host` 返回 `stage: input, code: unsupported-option`；未保存任何无效记录。
- 手动添加：草稿 `ssh -i ~/.ssh/id_ed25519 <user>@<host>` 探测成功；保存为 `ssh-ws-selftest` 后 `registered: true`，并通过 `stage: dsh` 校验；随后删除返回 `unregistered: true`，主机列表恢复为只剩两台来自 SSH 配置的主机。测试主机与临时报告已清理，当前 `manual-hosts.json` 为空。
- **v0.2.0 远程 shell 实测**：重载后工具表出现 `bash`、`list_host`、`change_host`；经官方 `bash` 工具定义以 `host: ssh-mac, cwd: /Users/merlin` 执行，返回 `exitCode: 0`、`PWD=/Users/merlin`、`UNAME=Darwin 25.6.0 x86_64`、`PYTHON=/usr/bin/python3`、Python 3.9.6、远端 PATH（`/Users/merlin/.openclaw/bin:/usr/bin:/bin:/usr/sbin:/sbin`），并带 `sandbox: { mode: 'danger-full-access', denied: false, remote: true }`。证明远端 Python 环境与路径生效，不经过 Windows。真实 GUI 点击尚未自动化。
- 单元测试：`node --test test/*.test.mjs`，17 项全部通过。

## 开发

源码即产物，不需要构建步骤：

```text
lib/index.js          宿主半区：托管配置、回环 API、主机管理、两阶段校验
lib/v8-compat.js      宿主 node:v8 序列化帧头 16 → 15 兼容处理
lib/ssh-target.js     地址 / ssh 命令解析、别名推导、Host 块与托管配置生成
lib/ssh-probe.js      真实 OpenSSH 探测、输出解码与错误分类
lib/client.js         客户端 bundle（window.__ModuleLoader__.load 注册 settings.section）
cordis.patch.yml      profile 补丁：本插件 + 官方执行主机组件
locale/{zh,en}.json   插件元信息本地化
test/*.test.mjs       Node 内置测试
icon.svg              原始图标
```

```bash
npm run check
npm test
npm pack --dry-run
```

## License

MIT，作者 [MerlinShieh](https://github.com/MerlinShieh)。
