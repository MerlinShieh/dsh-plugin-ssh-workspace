# dsh-plugin-ssh-workspace

English | [中文](README.md)

General-purpose **SSH remote workspaces** for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). Discover hosts from the current user's OpenSSH configuration, or add one manually by address or `ssh` command. Test the connection first, then add a folder on the remote host as a workspace. Starting with DSH 0.4, create sessions in that remote workspace; its files, POSIX `bash`, remote Windows PowerShell and `run_code` execute on that host over SSH using **that host's own PATH, Python/venv and toolchain** while session logs, the model and the UI stay local.

![Icon](icon.svg)

## Supported DSH versions

| Plugin version | Declared `engines.dsh` | Notes |
|---|---|---|
| **0.4.0 (current)** | `>=0.4.0-rc.1 <0.5.0-0` | Migrated to the DSH 0.4 `exec-host-policy` and remote-workspace flow; installed and reloaded successfully on `0.4.0-rc.1`. Only for DSH 0.4.x |
| 0.3.0 (historical tag) | `^0.3.0-rc.5` | For DSH 0.3.x: uses the old `tool-exec-host` and new-session option. **Does not load on DSH 0.4.x** |

When present, `engines.dsh` alone decides compatibility. The DSH 0.4 API and workspace flow are incompatible with 0.3, so 0.4.0 is a separate migration rather than a broad range that pretends to support both lines.

## Features

| Capability | Behaviour |
|---|---|
| Dynamic SSH config discovery | Discovers every concrete `Host` alias in the current user's `~/.ssh/config` (including `Include`). No host is hard-coded. Watches changes and hot-updates the available-host list |
| Manual address input | `user@host`, `user@host:port`, `ssh://user@host:port`, `[IPv6]:port`, bare hostname |
| Manual command input | e.g. `ssh -p 2222 -i ~/.ssh/id_ed25519 -l dev -J bastion -o ServerAliveInterval=30 dev@host`; supports `-p`, `-i`, `-l`, `-J`, `-o`, `-4/-6`, `-A`, `-C` and similar common flags |
| Connection test / validation | First a real non-interactive OpenSSH probe (BatchMode; returns platform/arch/home/latency), then after saving the official execution-host registry performs a DSH daemon-level check (provisions managed Node and the daemon on first use) |
| Never edits user config | Manual hosts live in `$DSH_HOME/dsh-plugin-ssh-workspace/ssh_config` (with `manual-hosts.json`). The managed file `Include`s your original config; the original is never modified |
| Remote workspace UI (DSH 0.4) | Reuses the official `client-ui-exec-host` “Add folder on another machine” flow, host picker and directory browser; sessions created in that workspace route tool calls to the remote directory |
| Remote POSIX shell (v0.2.0) | When Windows only exposes local `pwsh`, the plugin automatically mounts the official `bash` tool from the same DSH installation. On a selected remote host `bash` runs `/usr/bin/env bash -c …`, so `python3`, venvs, PATH and `/` paths are the remote ones; the model context explicitly marks the selected host as remote POSIX |
| Desktop compatibility | Automatically handles the V8 serialization version gap between Electron's embedded Node and official Node, with no remote shim, wrapper or pre-installed Node |

The interaction model follows mature solutions: [Claude Desktop SSH sessions](https://code.claude.com/docs/zh-TW/desktop-ssh) (enter an SSH config name, `user@hostname`, or an `ssh` command with only port/user/key settings, then Test connection) and [VS Code Remote-SSH](https://code.visualstudio.com/docs/remote/ssh) (add from SSH config, verify, then connect).

## Installation

> ⚠️ **Enable after installing**: `dsh plugin add` installs the package but does not add it to `dsh.profile.bundles`. Open **Settings → Plugins** and turn on `dsh-plugin-ssh-workspace` (the official plugin manager / `plugin_manager` tool does this for you).

### 1. GitHub (recommended)

```bash
dsh plugin --profile <profile> add "github:MerlinShieh/dsh-plugin-ssh-workspace"
```

### 2. Release tarball (offline / intranet)

```bash
dsh plugin --profile <profile> add https://github.com/MerlinShieh/dsh-plugin-ssh-workspace/releases/download/v0.4.0/dsh-plugin-ssh-workspace-0.4.0.tgz
```

### 3. Official Desktop app (Settings page)

The Desktop app exclusively owns the `desktop` profile. Use **Settings → Plugins → Add plugin** with one of the sources above or a local directory, then enable the bundle. `plugin_manager`'s `install_bundle` does the same.

### 4. Local path (development)

```powershell
pnpm add file:D:\path\to\dsh-plugin-ssh-workspace
```

`file:` is a snapshot. When installed through `plugin_manager install_bundle`, the directory is linked; disable and re-enable the bundle in Plugins after editing source to trigger recomposition (host `lib/index.js` changes may need an app restart).

> Not published to npm yet. Public installation is via GitHub or Release tarball.

## Usage

### 1. Manage hosts: Settings → SSH workspaces

- **Available hosts** lists dynamically discovered hosts (badge “from ~/.ssh/config”) and manual hosts (badge “manual”). Every host has a **Test connection** button.
- **Add SSH host manually**: enter an address or `ssh` command, optionally a custom alias (defaults to a name derived from the hostname, de-duplicated). **Test connection** validates the draft without saving. **Save and enable** first runs the same SSH probe, then saves the manual record and rebuilds the managed config, waits for the official discovery provider to register `ssh-<alias>`, and the UI automatically runs the DSH daemon-level validation.
- **Delete** (manual hosts only) removes it from the managed config. Hosts from `~/.ssh/config` can only be removed by editing the original file, which this plugin never modifies.
- Edits to `~/.ssh/config` and its `Include` files are picked up automatically by the available-host list and Settings list; you can also press **Refresh**.

Example inputs:

```text
mac
dev@build.example.com
dev@192.168.1.20:2222
ssh://dev@build.example.com:2200
ssh -p 2222 -i ~/.ssh/id_ed25519 dev@build.example.com
ssh -J jump@bastion -o ServerAliveInterval=30 dev@internal.example.com
```

Arbitrary flags are not accepted inline (e.g. `-x` gives a clear error). Put advanced options (`ProxyCommand`, port forwarding, etc.) into a Host block in `~/.ssh/config` and enter that alias instead.

### 2. Add a remote workspace and create a session (new in DSH 0.4)

DSH 0.4 removed the `remote-exec-host` option from the new-session composer. A **folder on a host is now a workspace**:

1. Open the **Workspaces** section in the sidebar.
2. Choose **Add folder on another machine** (the button right after **Add workspace**).
3. If several execution hosts are registered, choose the target host; in the directory browser pick the remote project directory and confirm.
4. Create a new session in the newly added remote workspace. Execution-host-aware tools (`read`, `write`, `edit`, `apply_patch`, `glob`, `grep`, non-persistent `bash`, `remote_powershell`, `run_code`, ...) run on the host and directory that own the workspace; the session workspace control marks the host.
5. To work locally, create a session in an ordinary local workspace. DSH 0.4 local workspaces can no longer switch an existing session's host, and a session's host cannot be chosen or cleared before the first message. `pwsh` and persistent shells are not remote-aware; see the next section.

### Cross-platform shell tool boundaries

- **Built-in `grep` / `glob` do not depend on a local `grep`**: they are DSH tools executed by the remote daemon. Official `dsh-exec-host-ssh` provisions ripgrep for the remote platform (observed on macOS x64 as `~/.cache/dsh/daemon/rg-1.18.0-darwin-x64`), so a Windows host without `grep`/`rg` still works. Matching rules, path separators and case behaviour follow the remote filesystem.
- **`bash` is remote-aware, with conditions**: official `dsh-tool-bash` documents that remote calls execute `/usr/bin/env bash -c <command>` and only support POSIX destinations (native Windows destinations fail with `REMOTE_SHELL_UNSUPPORTED`). Remote calls have no streaming/partial output, return only the tail after exit and write no spill file; a timeout does not become a background job; `run_in_background` requires the jobs registry.
- **`pwsh` and persistent shells are local-only**: official `dsh-tool-pwsh` / `dsh-tool-bash` docs state that `pwsh`, `dsh-tool-bash-persistent` and `dsh-tool-pwsh-persistent` fail with `HOST_UNSUPPORTED` on a non-local execution host. A Windows DSH session typically exposes only the local `pwsh` tool.
- **Since v0.2.0 the plugin automatically mounts the official non-persistent `bash` tool on Windows** (from the same DSH installation, `@deepseek-ai/dsh-tool-bash`; no extra runtime is downloaded). It contributes remote-platform context: in a remote workspace the model sees the owning host, remote directory and remote platform semantics, and knows that PATH, Python, venvs, compilers and paths belong to `bash`'s remote host. A mistaken local `bash` call on Windows is denied with advice to use `pwsh`, so Bash text is never handed to PowerShell; a remote `pwsh` call gets an equally clear denial.
- Therefore, from Windows to a remote Mac:

  ```python
  # The model calls bash; it runs remotely with the remote interpreter and dependencies
  bash(command="which python3 && python3 --version")
  bash(command="/Users/me/project/.venv/bin/python -m pytest -q", workdir="/Users/me/project")
  ```

  The first command returned the remote `/usr/bin/python3` and Python 3.9.6, not a Windows interpreter. If the project uses conda or another venv, use its absolute remote path or source the remote environment first. Relative paths of `read`/`write`/`edit` also resolve in the selected remote directory.
- `grep`, `sed`, `awk`, `find`, etc. typed inside a remote `bash` command are programs of the **remote OS** and follow its dialect: macOS ships BSD `grep`/`sed`, which differ from GNU tools in some flags (BSD `grep` typically lacks `-P`). Windows PowerShell cmdlets and `findstr` do not apply remotely; prefer DSH's `grep`/`glob` tools or portable POSIX syntax.

### v0.3.0: bidirectional cross-platform support

- **Platform-adaptive probing**: the SSH probe first runs POSIX commands (`printf` / `uname` / `$HOME`); if SSH connected but the remote command failed, it retries with `powershell.exe -EncodedCommand` and reads `COMPUTERNAME`, `OSVersion`, `PROCESSOR_ARCHITECTURE`, `USERPROFILE` to detect `win32` / x64 / arm64 / ia32. Auth, DNS, refused, host-key and timeout failures never trigger the fallback.
- **Per-platform runtime context**: the first time an execution host is selected, the plugin gets its real platform via `capabilities()` in the background and caches it. macOS/Linux gets `bash`, POSIX paths and `<venv>/bin/python` guidance; Windows gets `remote_powershell`, `C:\...` paths, `$env:NAME` and `<venv>\Scripts\python.exe`; while unknown, both rule sets are described in that request and the next request gets the precise one. No remote host is assumed to be POSIX.
- **Remote Windows PowerShell tool**: `remote_powershell` (`lib/remote-powershell.js`) runs `powershell.exe -NoLogo -NoProfile -NonInteractive -Command …` (falling back to `pwsh.exe`) inside the selected Windows remote daemon. This gives macOS/Linux → Windows and Windows → Windows a remote shell entry point. Foreground only; relative `workdir` resolves remotely; requires a full-access session (Windows remote daemons have no sandbox runner); on a POSIX remote it tells the model to use `bash`.
- macOS/Linux → macOS/Linux keeps using DSH's built-in remote-aware `bash`; Windows → macOS/Linux keeps the official `bash` mounted by v0.2.0. The plugin does not mount a duplicate `bash` on non-Windows hosts.
- **Verification boundary**: adaptive probing and the macOS regression passed locally. `remote_powershell` passed plugin mounting and syntax/unit checks, but this environment has neither a login-capable Windows OpenSSH server nor a real Mac/Linux machine for testing the Windows destination. Real Windows remote handshake/PowerShell execution is therefore implemented but not yet verified on live machines and must not be reported as tested.

## Connection detection and validation

1. **Parse input (no network)**: addresses and `ssh` commands are parsed into structured fields and translated into a controlled OpenSSH Host block. The raw string is never passed to a shell. Alias, port, option names and values are validated against injection.
2. **SSH draft probe**: writes the candidate Host block to a temporary config (which also Includes the user's config so jump-host aliases resolve) and runs the real `ssh -F <temp> -T -o BatchMode=yes -o NumberOfPasswordPrompts=0 -o ConnectTimeout=… -o ConnectionAttempts=1 -- <alias> <probe>`. It reads hostname, `uname -s/-m` and `$HOME` and returns latency/platform. The temporary directory is always removed.
3. **Save and wait for registration**: the manual record is written atomically to `manual-hosts.json` and the managed `ssh_config` is rebuilt; the official discovery provider notices the change and registers `ssh-<alias>` in the execution-host registry.
4. **DSH daemon validation**: calls official `execHosts.capabilities()` for the registered host. On first use it downloads and verifies managed Node 24.22.3, installs the execution daemon and ripgrep on the destination (observed ~3 s), and reports the remote platform, home and sandbox capability. **Only after this does the UI say “connected and verified by DSH”.**

Failures report the stage (`input`, `SSH`, `DSH execution host`, `registration`, `request`) with actionable guidance. SSH failures are classified into DNS, refused, timeout, unreachable, authentication, untrusted/changed host key, connection closed, etc., with the raw stderr (Windows GBK output is decoded automatically).

### Host keys and authentication

- Uses the local OpenSSH client. Keys, `ssh-agent`, `~/.ssh/config` and `ProxyJump` keep working. **Password / interactive keyboard auth is not supported** (DSH starts SSH non-interactively); use keys or an agent.
- The host key must already be in `known_hosts`. An unknown or changed key is reported clearly: first run `ssh <alias>` in a terminal to verify the fingerprint and trust it. **Never blindly overwrite a changed key** — verify whether the host was reinstalled or a MITM is involved. This version has no in-app first-use fingerprint confirmation dialog yet.

## How it works and compatibility

`cordis.patch.yml` inserts:

| Row id | Package | Role |
|---|---|---|
| `ssh-workspace-host` | this plugin's `lib/index.js` | Settings API, parsing/validation, managed config, V8 frame compatibility |
| `exec-host` | `@deepseek-ai/dsh-exec-host` | Execution-host registry and remote daemon connections |
| `exec-host-ssh-config` | `@deepseek-ai/dsh-exec-host-ssh-config` | Watches managed + user configs and dynamically registers/removes SSH hosts |
| `exec-host-policy` | `@deepseek-ai/dsh-exec-host-policy` | DSH 0.4 name of `tool-exec-host`: limits a session's allowed execution hosts and routes tools; the old `allowHostSwitch` setting was removed |
| `ssh-workspace-bash` | `@deepseek-ai/dsh-tool-bash` | Enabled on Windows only; provides the remote-aware non-persistent `bash` tool and its `bash -c` semantics. Not mounted twice on POSIX hosts where it already exists |
| `client-ui-exec-host` | `@deepseek-ai/dsh-client-ui-exec-host` | Remote workspaces (“Add folder on another machine”), host picker, directory browser and Environment panel row; configured with the DSH 0.4 `workspaces` directory |

The plugin's own `systemPrompt.context` reads the session's current host through DSH 0.4's `ctx.execHostPolicy.currentHost(agent.session)`: local returns `{ kind: 'local' }` and injects nothing; a remote workspace returns `{ kind: 'exec-host', id, cwd }` and the context describes the POSIX or Windows path, PATH and Python/venv rules for the real platform plus when to use `bash`, `remote_powershell` or local `pwsh`.

**Electron vs official Node V8 compatibility**: on DSH Desktop 0.3.0-rc.5, Electron 44.11.5 embeds Node reporting `v24.22.3` but V8 15.2, whose `node:v8` serialization format byte is `ff 10` (version 16). Official Node 24.22.3 / 26.13.1 use V8 13.6 / 14.6 with `ff 0f` (version 15). The execution-host protocol serializes every frame directly; older V8 rejects newer frames with `invalid or unsupported version`. When `lib/v8-compat.js` sees native format 16 on the **host**, it lowers the header of `serialize` output to 15 and calls `syncBuiltinESMExports()` (the newer host natively reads older replies). Tested: host-produced format-16 payloads with the downgraded header deserialize on official Node 24/26 for plain objects, arrays, Map/Set, Date, Error, RegExp, ArrayBuffer/Uint8Array and other protocol data. Therefore **no remote shim or wrapper is needed**, and no DSH installation file is modified. Other native formats are untouched; future DSH/Node upgrades require re-validation.

## Security model

- The settings RPC is mounted only for loopback hosts (or authorities listed in `webRuntime.trustedHosts`), requires same-origin browser markers, `POST`, `content-type: application/json`, and caps the body at 32 KiB — the same anti-DNS-rebinding / anti-CSRF fence as `dsh-plugin-restart-control`. It is not user authentication.
- The plugin writes only two files under `$DSH_HOME/dsh-plugin-ssh-workspace/` and **never reads or writes `~/.ssh/config`**; it only Includes it into the managed config. `manual-hosts.json` stores no password, token or private key content.
- `-o Key=Value` is passed to the local `ssh` as OpenSSH config; options such as `ProxyCommand` run local commands. Only add hosts and options you trust. The API rejects newline/NUL injection and invalid keywords/aliases.
- Removing a manual host changes the managed config only; remote directories and remote `~/.cache/dsh` caches are untouched.

## Known limitations

- **POSIX remotes are verified; the Windows-remote code path is implemented but not live-tested.** Official execution-host packages support native Windows PowerShell destinations; v0.3.0 adds adaptive probing, platform context and the `remote_powershell` tool, but this environment lacks a login-capable Windows SSH target and a Mac/Linux host, so handshake, Node bootstrap and PowerShell execution still need validation on real combinations.
- **The file tree, terminals and diff panels still show local content**; session logs, the model and the Web UI stay local. Only execution-host-aware tools run remotely; `pwsh`, persistent shells and other non-remote-aware tools fail with `HOST_UNSUPPORTED` and can be used after switching back. The `bash` tool mounted on Windows is for remote POSIX hosts only; local calls are guarded and should use `pwsh`.
- One execution host per session; sessions that used the worktree plugin cannot switch hosts; subagents start locally.
- In workspace-write / read-only modes, shell commands need a sandbox runner on the remote host (e.g. `bwrap` on Linux), otherwise they fail. Full access runs unconstrained. The tested macOS host reports no sandbox runners, so remote shell commands there require full access (the user's choice); file tools remain fenced by the daemon itself.
- Manual hosts appear under their alias (derived from hostname by default) in the DSH 0.4 “Add folder on another machine” host picker. Editing a saved manual host is not supported; delete and re-add it.
- Official execution-host packages are still experimental in DSH 0.4.0-rc.1; host or protocol upgrades may require adaptation. This plugin's 0.4.0 version is verified only on `0.4.0-rc.1` and makes no claim about future 0.5.x.
- **Not exercised by real clicks**: automated verification covered settings registration, the complete host-side flow and remote execution; a real mouse click / screenshot in the Desktop window was not performed automatically. Check the rendered Settings page visually.

## DSH 0.4.0-rc.1 migration verification (2026-12-27)

- `Runtime.getVersion` returned `0.4.0-rc.1`; official guides `v0.3.0-rc.3/exec-host-policy-rename` and `exec-host-workspaces` were checked.
- `cordis.patch.yml` replaces `@deepseek-ai/dsh-tool-exec-host` / `tool-exec-host` with `@deepseek-ai/dsh-exec-host-policy` / `exec-host-policy`, removes the deleted `allowHostSwitch`, and adds `workspaces: !!js dshPath('data', 'client-ui-exec-host', 'workspaces')` to `client-ui-exec-host`.
- `lib/index.js` injects `execHostPolicy`; its context callback uses `ctx.execHostPolicy.currentHost(agent.session)` with `kind === 'exec-host'`, `id` and `cwd`. The other used APIs (`execHosts.define/list/handle/capabilities`, `execution.host`, `systemPrompt.context`, `tools.guard`) were checked present in 0.4.0-rc.1.
- `plugin_manager set_bundle('dsh-plugin-ssh-workspace', enabled=true)` returned `application: applied`, `warnings: []`; `list_bundles` showed version `0.4.0`, `enabled: true`, rows `ssh-workspace-host`, `exec-host`, `exec-host-ssh-config`, `exec-host-policy`, `ssh-workspace-bash`, `client-ui-exec-host`; `cordis_inspect` showed settings slot `settings.section` occupants `ssh-workspace` and `restart-control` both `active`. A real GUI click through the remote-workspace flow and a fresh remote tool invocation were not performed here and remain to be confirmed on the live UI. The old 0.3.0 record is kept below as history.

## Historical verification record (DSH 0.3.0-rc.5, 2026-12-26)

- Environment: DSH Desktop `0.3.0-rc.5` (Electron 44.11.5) on Windows; LAN macOS x86_64 (`Darwin 25.6.0`, OpenSSH alias `mac`).
- `plugin_manager install_bundle` returned `application: applied`; `cordis_inspect` showed settings slot `ssh-workspace` (order 65) active and new-session option `remote-exec-host` active.
- Dynamic discovery: host `snapshot()` returned `reims-macos` and `mac`, both `source: ssh-config` from the current `~/.ssh/config`; `ssh -F <managed> -G mac` resolved the user, hostname, port, identity file and known_hosts settings.
- Valid host check: `testRegisteredHost('ssh-mac')` → `status: ok, stage: dsh`, `platform: darwin`, home and sandbox capability; SSH probe ~250 ms, daemon verification ~3.1 s.
- Invalid host checks: `reims-macos` (port not listening) → `stage: ssh, code: refused` with Chinese guidance plus raw error; draft `ssh -x host` → `stage: input, code: unsupported-option`. No invalid record was saved.
- Manual flow: draft `ssh -i ~/.ssh/id_ed25519 <user>@<host>` succeeded; saving as `ssh-ws-selftest` returned `registered: true` and passed `stage: dsh`; deleting returned `unregistered: true` and restored only the two SSH-config hosts. The test host and temporary report were cleaned up; `manual-hosts.json` is empty now.
- **v0.2.0 remote-shell verification**: after reload the tool list included `bash`, `list_host` and `change_host`. Invoking the official `bash` tool definition with `host: ssh-mac, cwd: /Users/merlin` returned `exitCode: 0`, `PWD=/Users/merlin`, `UNAME=Darwin 25.6.0 x86_64`, `PYTHON=/usr/bin/python3`, Python 3.9.6 and the remote PATH (`/Users/merlin/.openclaw/bin:/usr/bin:/bin:/usr/sbin:/sbin`), with `sandbox: { mode: 'danger-full-access', denied: false, remote: true }`. This proves the remote Python environment and paths are used, not Windows. Real GUI clicks are still not automated.
- Unit tests: `node --test test/*.test.mjs`, 17 passed.

## Development

Source is the artifact; there is no build step:

```text
lib/index.js          host half: managed config, loopback API, host management, two-stage verification
lib/v8-compat.js      host node:v8 frame header 16 → 15 compatibility
lib/ssh-target.js     address/command parsing, alias derivation, Host blocks and managed config
lib/ssh-probe.js      real OpenSSH probe, output decoding and error classification
lib/client.js         client bundle (window.__ModuleLoader__.load, registers settings.section)
cordis.patch.yml      profile patch: this plugin + official execution-host packages
locale/{zh,en}.json   localized plugin metadata
test/*.test.mjs       Node built-in test runner tests
icon.svg              original icon
```

```bash
npm run check
npm test
npm pack --dry-run
```

## License

MIT, by [MerlinShieh](https://github.com/MerlinShieh).
