/**
 * 在本地用真实 OpenSSH 客户端做一次非交互连通性探测。
 * 先尝试 POSIX 探测（printf / uname / $HOME）；若远端命令失败则回退到 Windows PowerShell 探测
 * （powershell.exe -EncodedCommand，返回 COMPUTERNAME / OSVersion / PROCESSOR_ARCHITECTURE / USERPROFILE）。
 * 只负责测通、读取远端基本信息和把失败翻译成可操作的中文提示；不保存任何配置。
 * @module dsh-plugin-ssh-workspace/ssh-probe
 */
import { spawn } from 'node:child_process'

const OK = '__DSH_SSH_WORKSPACE_PROBE_OK__'
const END = '__DSH_SSH_WORKSPACE_PROBE_END__'
const MAX_OUTPUT_BYTES = 128 * 1024
const MAX_DETAIL_CHARS = 1500

/** 远端 POSIX shell 探测脚本。 */
const POSIX_COMMAND = [
	`printf '%s\\n' '${OK}'`,
	'hostname 2>/dev/null || true',
	'uname -s 2>/dev/null || true',
	'uname -m 2>/dev/null || true',
	'printf \'%s\\n\' "$HOME"',
	`printf '%s\\n' '${END}'`,
].join('; ')

/** 远端 Windows PowerShell 探测脚本（UTF-16LE Base64，经 ssh 默认 shell 启动，避免引号问题）。 */
function windowsProbeCommand() {
	const script = [
		"$ErrorActionPreference = 'Stop'",
		'[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8',
		`Write-Output '${OK}'`,
		'Write-Output $env:COMPUTERNAME',
		"Write-Output ([System.Environment]::OSVersion.VersionString -replace '[^\\x20-\\x7E]', '')",
		'Write-Output $env:PROCESSOR_ARCHITECTURE',
		'Write-Output $env:USERPROFILE',
		`Write-Output '${END}'`,
	].join('; ')
	const encoded = Buffer.from(script, 'utf16le').toString('base64')
	return `powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ${encoded}`
}

/**
 * Windows OpenSSH 的本地化 stderr 可能是 GBK；先按 UTF-8 解，出现替换字符再尝试 GBK。
 * @param {Buffer} buffer 原始字节。
 */
export function decodeOutput(buffer) {
	const utf8 = buffer.toString('utf8')
	if (!utf8.includes('\uFFFD')) return utf8
	try {
		return new TextDecoder('gbk').decode(buffer)
	} catch {
		return utf8.replace(/\uFFFD/g, '?')
	}
}

function cleanDetail(text) {
	return text
		.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
		.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
		.trim()
		.slice(0, MAX_DETAIL_CHARS)
}

/**
 * 把 OpenSSH 的错误归纳为稳定类别，供界面显示建议。
 * @param {{ stderr: string, stdout: string, timedOut: boolean, timeoutMs: number, exitCode: number | null }} input
 */
export function classifySshFailure(input) {
	if (input.timedOut) {
		return {
			code: 'timeout',
			message: `连接超时（${Math.ceil(input.timeoutMs / 1000)} 秒内没有完成）。`,
			hint: '检查地址、端口、防火墙或 VPN；网络较慢时可改用更长的 ConnectTimeout，或先手动运行 ssh 验证。',
		}
	}
	const text = `${input.stderr}\n${input.stdout}`.toLowerCase()
	if (/could not resolve hostname|name or service not known|nodename nor servname|temporary failure in name resolution|no such host|名称解析|无法解析/.test(text)) {
		return { code: 'dns', message: '无法解析主机名。', hint: '检查地址拼写、当前网络与 DNS，或改用 IP 地址；mDNS 的 .local 名称在 Windows 上可能暂时不可解析。' }
	}
	if (/host key verification failed|remote host identification has changed|offending .* key|host key.*changed/.test(text)) {
		return {
			code: 'host-key',
			message: '主机密钥尚未信任，或与本机记录不一致。',
			hint: '先在终端运行一次 ssh <别名> 核对指纹并写入 known_hosts。若提示密钥已变化，请不要贸然继续，先确认远端是否重装或是否遭到中间人攻击。',
		}
	}
	if (/permission denied|authentication failed|no more authentication methods|publickey.*denied|认证失败|权限被拒绝/.test(text)) {
		return {
			code: 'auth',
			message: 'SSH 认证失败。',
			hint: '确认用户名、私钥（-i 或 IdentityFile）和 ssh-agent。DSH 使用非交互 SSH，仅支持密钥或 agent，不能输入密码。',
		}
	}
	if (/connection refused|连接被拒绝/.test(text)) {
		return { code: 'refused', message: '连接被拒绝。', hint: '检查端口是否正确、远端 sshd 是否在运行、防火墙是否放行。' }
	}
	if (/no route to host|network is unreachable|host is unreachable|network unreachable/.test(text)) {
		return { code: 'unreachable', message: '网络不可达。', hint: '确认本机与远端在同一网络、VPN 已连接、IP 地址正确。' }
	}
	if (/connection timed out|operation timed out|timed out,|连接超时/.test(text)) {
		return { code: 'timeout', message: '连接超时。', hint: '检查地址、端口、防火墙、路由器隔离或 VPN。' }
	}
	if (/connection closed|closed by remote host|connection reset|broken pipe|banner exchange/.test(text)) {
		return { code: 'connection-lost', message: 'SSH 连接建立过程中被远端关闭。', hint: '确认目标端口确实是 SSH 服务、远端 sshd 日志以及是否有代理或堡垒机拦截。' }
	}
	return {
		code: 'ssh-failed',
		message: `SSH 连接失败${input.exitCode === null ? '' : `（退出码 ${input.exitCode}）`}。`,
		hint: '查看下方原始错误；可先在终端运行同样的 ssh 命令排查。',
	}
}

/** 运行一次 ssh 并收集受限输出。 */
function spawnSsh(sshExecutable, args, timeoutMs) {
	const started = Date.now()
	return new Promise(resolve => {
		let child
		try {
			child = spawn(sshExecutable, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
		} catch (error) {
			resolve({ spawnError: error, latencyMs: 0 })
			return
		}
		const stdout = []
		const stderr = []
		let outBytes = 0
		let errBytes = 0
		let killedBySize = false
		let timedOut = false
		let settled = false
		const collect = (target, chunk, kind) => {
			const current = kind === 'stdout' ? outBytes : errBytes
			if (current >= MAX_OUTPUT_BYTES) return
			const piece = chunk.length > MAX_OUTPUT_BYTES - current ? chunk.subarray(0, MAX_OUTPUT_BYTES - current) : chunk
			target.push(piece)
			if (kind === 'stdout') outBytes += piece.length
			else errBytes += piece.length
			if (outBytes + errBytes >= MAX_OUTPUT_BYTES * 2) {
				killedBySize = true
				child.kill()
			}
		}
		child.stdout.on('data', chunk => collect(stdout, chunk, 'stdout'))
		child.stderr.on('data', chunk => collect(stderr, chunk, 'stderr'))
		const timer = setTimeout(() => {
			timedOut = true
			child.kill()
		}, timeoutMs + 1500)
		const finish = (code, signal) => {
			if (settled) return
			settled = true
			clearTimeout(timer)
			const out = decodeOutput(Buffer.concat(stdout))
			const err = decodeOutput(Buffer.concat(stderr))
			resolve({
				exitCode: code,
				signal,
				timedOut,
				killedBySize,
				stdout: out,
				stderr: err,
				detail: cleanDetail(err.trim() || out.trim()),
				latencyMs: Date.now() - started,
			})
		}
		child.on('error', error => {
			if (settled) return
			settled = true
			clearTimeout(timer)
			resolve({ spawnError: error, latencyMs: Date.now() - started })
		})
		child.on('close', finish)
	})
}

/** 拆分输出里由成功标记包住的行；没有标记时返回 undefined。 */
function markedLines(text, startMark, endMark) {
	const lines = text.replace(/\r/g, '').split('\n').map(line => line.trim())
	const start = lines.indexOf(startMark)
	const end = start === -1 ? -1 : lines.indexOf(endMark, start + 1)
	return start === -1 || end === -1 ? undefined : lines.slice(start + 1, end)
}

function normalizeWindowsArch(raw) {
	const value = raw.trim().toUpperCase()
	if (value === 'AMD64' || value === 'X64' || value === 'X86_64') return 'x64'
	if (value === 'ARM64' || value === 'AARCH64') return 'arm64'
	if (value === 'X86' || value === 'I386' || value === 'I686') return 'ia32'
	return raw.trim().toLowerCase()
}

function sshArgs(configFile, alias, timeoutMs, command) {
	const connectTimeoutSeconds = Math.max(1, Math.ceil(timeoutMs / 1000))
	return [
		'-F', configFile,
		'-T',
		'-o', 'BatchMode=yes',
		'-o', 'NumberOfPasswordPrompts=0',
		'-o', `ConnectTimeout=${connectTimeoutSeconds}`,
		'-o', 'ConnectionAttempts=1',
		'--', alias, command,
	]
}

function failureFromAttempt(attempt, timeoutMs) {
	if (attempt.spawnError) {
		const error = attempt.spawnError
		return { ok: false, latencyMs: attempt.latencyMs, code: error?.code === 'ENOENT' ? 'ssh-not-found' : 'ssh-spawn-failed', message: `无法启动 ssh：${error?.message ?? error}`, hint: '确认本机已安装 OpenSSH 客户端（ssh 在 PATH 中）。', detail: String(error?.message ?? error) }
	}
	const failure = classifySshFailure({ stderr: attempt.stderr, stdout: attempt.stdout, timedOut: attempt.timedOut, timeoutMs, exitCode: attempt.exitCode })
	return { ok: false, latencyMs: attempt.latencyMs, ...failure, exitCode: attempt.exitCode, detail: attempt.detail }
}

/**
 * 执行探测：先 POSIX，失败则回退 Windows PowerShell。成功结果里的 `platform` 是规范化的
 * `darwin` / `linux` / `win32`，`home` 是对应平台的绝对目录，`arch` 使用 Node 的 x64/arm64/ia32。
 * @param {{ alias: string, configFile: string, timeoutMs?: number, sshExecutable?: string }} options
 */
export async function runSshProbe(options) {
	const { alias, configFile } = options
	const timeoutMs = options.timeoutMs ?? 20_000
	const sshExecutable = options.sshExecutable ?? 'ssh'
	const started = Date.now()

	const posixAttempt = await spawnSsh(sshExecutable, sshArgs(configFile, alias, timeoutMs, POSIX_COMMAND), timeoutMs)
	if (!posixAttempt.spawnError) {
		const lines = markedLines(posixAttempt.stdout, OK, END)
		const home = lines?.[3] ?? ''
		if (lines !== undefined && lines.length >= 4 && home.startsWith('/') && lines[1] !== '') {
			const lowered = lines[1].toLowerCase()
			return {
				ok: true,
				latencyMs: posixAttempt.latencyMs,
				remote: { hostName: lines[0] ?? '', platform: lowered === 'darwin' ? 'darwin' : lowered === 'linux' ? 'linux' : lowered, platformRaw: lines[1], arch: lines[2] ?? '', home },
			}
		}
	}
	const posixFailure = failureFromAttempt(posixAttempt, timeoutMs)
	// 只有“SSH 已连上但远端命令不是 POSIX 方言”这类失败才值得再试 Windows 探测；
	// 认证、DNS、主机密钥、超时等失败对两种平台相同，直接返回更准确。
	if (!['ssh-failed', 'connection-lost'].includes(posixFailure.code)) return posixFailure

	const windowsAttempt = await spawnSsh(sshExecutable, sshArgs(configFile, alias, timeoutMs, windowsProbeCommand()), timeoutMs)
	if (!windowsAttempt.spawnError) {
		const lines = markedLines(windowsAttempt.stdout, OK, END)
		const home = lines?.[3] ?? ''
		if (lines !== undefined && lines.length >= 4 && /^(?:[A-Za-z]:[\\/]|\\\\)/.test(home) && lines[1] !== '') {
			return {
				ok: true,
				latencyMs: Date.now() - started,
				remote: { hostName: lines[0] ?? '', platform: 'win32', platformRaw: 'Windows', arch: normalizeWindowsArch(lines[2] ?? ''), home },
			}
		}
	}
	const windowsFailure = failureFromAttempt(windowsAttempt, timeoutMs)
	// 若 Windows 尝试拿到的是可读的 PowerShell 错误，就展示它；否则保留第一次 POSIX 尝试的诊断。
	if (windowsFailure.code !== 'ssh-failed' || (windowsAttempt.detail ?? '') !== '') return { ...windowsFailure, latencyMs: Date.now() - started }
	return { ...posixFailure, latencyMs: Date.now() - started }
}
