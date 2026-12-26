/**
 * 在本地用真实 OpenSSH 客户端做一次非交互连通性探测。
 * 只负责测通、读取远端基本信息和把失败翻译成可操作的中文提示；不保存任何配置。
 * @module dsh-plugin-ssh-workspace/ssh-probe
 */
import { spawn } from 'node:child_process'

/** 探测输出中成功标记前后的分隔行。 */
const OK = '__DSH_SSH_WORKSPACE_PROBE_OK__'
const END = '__DSH_SSH_WORKSPACE_PROBE_END__'
const MAX_OUTPUT_BYTES = 128 * 1024
const MAX_DETAIL_CHARS = 1500

const PROBE_COMMAND = [
	`printf '%s\\n' '${OK}'`,
	'hostname 2>/dev/null || true',
	'uname -s 2>/dev/null || true',
	'uname -m 2>/dev/null || true',
	'printf \'%s\\n\' "$HOME"',
	`printf '%s\\n' '${END}'`,
].join('; ')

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

/** @param {string} text */
function cleanDetail(text) {
	// 去掉 ANSI 控制序列与终端控制字符，保留换行便于阅读。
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

/**
 * 执行探测：`ssh -F <config> -T -o BatchMode=yes ... -- <alias> <probe>`。
 * @param {{ alias: string, configFile: string, timeoutMs?: number, sshExecutable?: string }} options
 * @returns {Promise<{ ok: boolean, latencyMs: number, remote?: { hostName: string, platform: string, platformRaw: string, arch: string, home: string }, code?: string, message?: string, hint?: string, detail?: string, exitCode?: number | null }>}
 */
export function runSshProbe(options) {
	const { alias, configFile } = options
	const timeoutMs = options.timeoutMs ?? 20_000
	const sshExecutable = options.sshExecutable ?? 'ssh'
	const connectTimeoutSeconds = Math.max(1, Math.ceil(timeoutMs / 1000))
	const args = [
		'-F', configFile,
		'-T',
		'-o', 'BatchMode=yes',
		'-o', 'NumberOfPasswordPrompts=0',
		'-o', `ConnectTimeout=${connectTimeoutSeconds}`,
		'-o', 'ConnectionAttempts=1',
		'--', alias, PROBE_COMMAND,
	]
	const started = Date.now()
	return new Promise((resolve) => {
		let child
		try {
			child = spawn(sshExecutable, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
		} catch (error) {
			resolve({ ok: false, latencyMs: 0, code: 'ssh-not-found', message: `无法启动 ${sshExecutable}：${error?.message ?? error}`, hint: '确认本机已安装 OpenSSH 客户端，并让 ssh 在 PATH 中。', detail: String(error?.message ?? error) })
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
			const latencyMs = Date.now() - started
			const out = decodeOutput(Buffer.concat(stdout))
			const err = decodeOutput(Buffer.concat(stderr))
			// 默认日志级别是必要的：Windows OpenSSH 在 LogLevel=ERROR 时会把 Connection refused 等
			// 致命连接错误也吞掉，只剩退出码 255，用户就看不到原因了。
			const detail = cleanDetail(err.trim() || out.trim())
			const lines = out.replace(/\r/g, '').split('\n').map(l => l.trim())
			const start = lines.indexOf(OK)
			const end = start === -1 ? -1 : lines.indexOf(END, start + 1)
			if (!timedOut && !killedBySize && code === 0 && start !== -1 && end !== -1 && end >= start + 5) {
				const hostName = lines[start + 1] ?? ''
				const platformRaw = lines[start + 2] ?? ''
				const arch = lines[start + 3] ?? ''
				const home = lines[start + 4] ?? ''
				if (home.startsWith('/') && platformRaw !== '') {
					const lowered = platformRaw.toLowerCase()
					resolve({
						ok: true,
						latencyMs,
						remote: {
							hostName,
							platform: lowered === 'darwin' ? 'darwin' : lowered === 'linux' ? 'linux' : lowered,
							platformRaw,
							arch,
							home,
						},
					})
					return
				}
				resolve({ ok: false, latencyMs, code: 'unsupported-remote', message: 'SSH 已登录，但远端没有返回预期的 POSIX shell 探测结果。', hint: '当前校验针对 Linux 与 macOS 远端；Windows 原生远端的 PowerShell 场景尚未验证。', detail })
				return
			}
			const failure = classifySshFailure({ stderr: err, stdout: out, timedOut, timeoutMs, exitCode: code })
			resolve({ ok: false, latencyMs, ...failure, exitCode: code, detail: detail || (signal ? `ssh 被信号 ${signal} 终止` : '') })
		}
		child.on('error', (error) => {
			if (settled) return
			settled = true
			clearTimeout(timer)
			resolve({ ok: false, latencyMs: Date.now() - started, code: error?.code === 'ENOENT' ? 'ssh-not-found' : 'ssh-spawn-failed', message: `无法启动 ssh：${error?.message ?? error}`, hint: '确认本机已安装 OpenSSH 客户端（ssh 在 PATH 中）。', detail: String(error?.message ?? error) })
		})
		child.on('close', finish)
	})
}
