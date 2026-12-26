# dsh-plugin-ssh-workspace

English | [中文](README.md)

General-purpose **SSH remote workspaces** for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). When creating a session, choose a host discovered from the current user's OpenSSH configuration, or add one manually by address or `ssh` command. Test the connection first, then pick the host and a remote project directory. The session's file, shell and `run_code` tools execute on that host over SSH; session logs, the model and the UI stay local.

![Icon](icon.svg)

## Features

| Capability | Behaviour |
|---|---|
| Dynamic SSH config discovery | Discovers every concrete `Host` alias in the current user's `~/.ssh/config` (including `Include`). No host is hard-coded. Watches changes and hot-updates the new-session menu |
| Manual address input | `user@host`, `user@host:port`, `ssh://user@host:port`, `[IPv6]:port`, bare hostname |
| Manual command input | e.g. `ssh -p 2222 -i ~/.ssh/id_ed25519 -l dev -J bastion -o ServerAliveInterval=30 dev@host`; supports `-p`, `-i`, `-l`, `-J`, `-o`, `-4/-6`, `-A`, `-C` and similar common flags |
| Connection test / validation | First a real non-interactive OpenSSH probe (BatchMode; returns platform/arch/home/latency), then after saving the official execution-host registry performs a DSH daemon-level check (provisions managed Node and the daemon on first use) |
| Never edits user config | Manual hosts live in `$DSH_HOME/dsh-plugin-ssh-workspace/ssh_config` (with `manual-hosts.json`). The managed file `Include`s your original config; the original is never modified |
| New-session UI | Reuses the official experimental execution-host option, remote directory browser and Environment panel row; tools are routed to the chosen remote directory |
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
dsh plugin --profile <profile> add https://github.com/MerlinShieh/dsh-plugin-ssh-workspace/releases/download/v0.1.0/dsh-plugin-ssh-workspace-0.1.0.tgz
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
- Edits to `~/.ssh/config` and its `Include` files are picked up automatically by the new-session menu and Settings list; you can also press **Refresh**.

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

### 2. Create a session

1. **Create a new session** (existing sessions do not gain the option retroactively).
2. Open the option that showed **Local machine** on the right of the composer; choose the discovered or manual host.
3. In the directory browser starting at the remote user's home, pick the project directory and click **Open**.
4. Execution-host-aware tools (`read`, `write`, `edit`, `apply_patch`, `glob`, `grep`, non-persistent `bash`, `run_code`, ...) now run in that remote directory. The **Environment** section in the session panel shows the current host and directory. **`pwsh` and persistent shells are not remote-aware**; see the next section.
5. Choose **Local machine** in the same option to return to the local host.

### Cross-platform shell tool boundaries

- **Built-in `grep` / `glob` do not depend on a local `grep`**: they are DSH tools executed by the remote daemon. Official `dsh-exec-host-ssh` provisions ripgrep for the remote platform (observed on macOS x64 as `~/.cache/dsh/daemon/rg-1.18.0-darwin-x64`), so a Windows host without `grep`/`rg` still works. Matching rules, path separators and case behaviour follow the remote filesystem.
- **`bash` is remote-aware, with conditions**: official `dsh-tool-bash` documents that remote calls execute `/usr/bin/env bash -c <command>` and only support POSIX destinations (native Windows destinations fail with `REMOTE_SHELL_UNSUPPORTED`). Remote calls have no streaming/partial output, return only the tail after exit and write no spill file; a timeout does not become a background job; `run_in_background` requires the jobs registry.
- **`pwsh` and persistent shells are local-only**: official `dsh-tool-pwsh` / `dsh-tool-bash` docs state that `pwsh`, `dsh-tool-bash-persistent` and `dsh-tool-pwsh-persistent` fail with `HOST_UNSUPPORTED` on a non-local execution host. A Windows DSH session typically exposes only the local `pwsh` tool (observed in the development session); switching to a remote Mac does **not** replace it with `bash`.
- Consequently, from Windows to a remote Mac: file edits, `glob`/`grep` search and `run_code` work, but if the profile only mounts `pwsh` the model has no plain shell tool for the remote host. Remote shell commands require a profile that also provides the remote-aware non-persistent `bash` tool. **v0.1.0 only wires the execution-host and host-selection chain; it does not add a `bash` tool on Windows.** This is a known limitation and a future version can add a remote shell entry point.
- `grep`, `sed`, `awk`, `find`, etc. typed inside a remote `bash` command are programs of the **remote OS** and follow its dialect: macOS ships BSD `grep`/`sed`, which differ from GNU tools in some flags (BSD `grep` typically lacks `-P`). Windows PowerShell cmdlets and `findstr` do not apply remotely; prefer DSH's `grep`/`glob` tools or portable POSIX syntax.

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
| `tool-exec-host` | `@deepseek-ai/dsh-tool-exec-host` | Routes execution-host-aware tools to the session's selected host/directory |
| `client-ui-exec-host` | `@deepseek-ai/dsh-client-ui-exec-host` | New-session host option, remote directory browser, Environment panel row |

**Electron vs official Node V8 compatibility**: on DSH Desktop 0.3.0-rc.5, Electron 44.11.5 embeds Node reporting `v24.22.3` but V8 15.2, whose `node:v8` serialization format byte is `ff 10` (version 16). Official Node 24.22.3 / 26.13.1 use V8 13.6 / 14.6 with `ff 0f` (version 15). The execution-host protocol serializes every frame directly; older V8 rejects newer frames with `invalid or unsupported version`. When `lib/v8-compat.js` sees native format 16 on the **host**, it lowers the header of `serialize` output to 15 and calls `syncBuiltinESMExports()` (the newer host natively reads older replies). Tested: host-produced format-16 payloads with the downgraded header deserialize on official Node 24/26 for plain objects, arrays, Map/Set, Date, Error, RegExp, ArrayBuffer/Uint8Array and other protocol data. Therefore **no remote shim or wrapper is needed**, and no DSH installation file is modified. Other native formats are untouched; future DSH/Node upgrades require re-validation.

## Security model

- The settings RPC is mounted only for loopback hosts (or authorities listed in `webRuntime.trustedHosts`), requires same-origin browser markers, `POST`, `content-type: application/json`, and caps the body at 32 KiB — the same anti-DNS-rebinding / anti-CSRF fence as `dsh-plugin-restart-control`. It is not user authentication.
- The plugin writes only two files under `$DSH_HOME/dsh-plugin-ssh-workspace/` and **never reads or writes `~/.ssh/config`**; it only Includes it into the managed config. `manual-hosts.json` stores no password, token or private key content.
- `-o Key=Value` is passed to the local `ssh` as OpenSSH config; options such as `ProxyCommand` run local commands. Only add hosts and options you trust. The API rejects newline/NUL injection and invalid keywords/aliases.
- Removing a manual host changes the managed config only; remote directories and remote `~/.cache/dsh` caches are untouched.

## Known limitations

- **Only POSIX remotes are verified** (macOS / Linux). The official execution-host packages support native Windows PowerShell destinations, but this plugin's probe/validation targets a POSIX shell; Windows destinations are unverified.
- **The file tree, terminals and diff panels still show local content**; session logs, the model and the Web UI stay local. Only execution-host-aware tools run remotely; `pwsh`, persistent shells and other non-remote-aware tools fail with `HOST_UNSUPPORTED` and can be used after switching back (see “Cross-platform shell tool boundaries” above).
- One execution host per session; sessions that used the worktree plugin cannot switch hosts; subagents start locally.
- In workspace-write / read-only modes, shell commands need a sandbox runner on the remote host (e.g. `bwrap` on Linux), otherwise they fail. Full access runs unconstrained. The tested macOS host reports no sandbox runners, so remote shell commands there require full access (the user's choice); file tools remain fenced by the daemon itself.
- Manual hosts appear in the new-session menu under their alias (derived from hostname by default). Editing a saved manual host is not supported; delete and re-add it.
- Official execution-host packages are still experimental in DSH 0.3.0-rc.5; host or protocol upgrades may require adaptation.
- **Not exercised by real clicks**: automated verification covered settings registration, the complete host-side flow and remote execution; a real mouse click / screenshot in the Desktop window was not performed automatically. Check the rendered Settings page visually.

## Verification record (2026-12-26)

- Environment: DSH Desktop `0.3.0-rc.5` (Electron 44.11.5) on Windows; LAN macOS x86_64 (`Darwin 25.6.0`, OpenSSH alias `mac`).
- `plugin_manager install_bundle` returned `application: applied`; `cordis_inspect` showed settings slot `ssh-workspace` (order 65) active and new-session option `remote-exec-host` active.
- Dynamic discovery: host `snapshot()` returned `reims-macos` and `mac`, both `source: ssh-config` from the current `~/.ssh/config`; `ssh -F <managed> -G mac` resolved the user, hostname, port, identity file and known_hosts settings.
- Valid host check: `testRegisteredHost('ssh-mac')` → `status: ok, stage: dsh`, `platform: darwin`, home and sandbox capability; SSH probe ~250 ms, daemon verification ~3.1 s.
- Invalid host checks: `reims-macos` (port not listening) → `stage: ssh, code: refused` with Chinese guidance plus raw error; draft `ssh -x host` → `stage: input, code: unsupported-option`. No invalid record was saved.
- Manual flow: draft `ssh -i ~/.ssh/id_ed25519 <user>@<host>` succeeded; saving as `ssh-ws-selftest` returned `registered: true` and passed `stage: dsh`; deleting returned `unregistered: true` and restored only the two SSH-config hosts. The test host and temporary report were cleaned up; `manual-hosts.json` is empty now.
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
