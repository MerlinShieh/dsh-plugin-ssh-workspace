/**
 * remote_powershell：在会话选中的 Windows 远端执行主机上运行 Windows PowerShell。
 *
 * 官方 dsh-tool-pwsh 只支持本地；官方 dsh-tool-bash 对 win32 远端返回 REMOTE_SHELL_UNSUPPORTED。
 * 本工具使用官方执行主机函数在远端 daemon 内启动 powershell.exe，因此 macOS/Linux 本机连到
 * Windows 主机、Windows 本机连到另一台 Windows 主机时，都能使用 Windows 的 PATH、Python、venv、
 * 盘符路径与 PowerShell 语法。这里只实现前台执行；权限上要求会话为完全权限（Windows 远端 daemon
 * 没有可用沙箱 runner）。
 * @module dsh-plugin-ssh-workspace/remote-powershell
 */

/** 固定的远端函数结果校验：结构不对时给出可读错误，而不是静默接受。 */
const runnerResultSchema = {
	safeParse(value) {
		if (value === null || typeof value !== 'object') return { success: false, error: { message: '远端 PowerShell 返回了非对象结果' } }
		return { success: true, data: value }
	},
}

/**
 * 在远端 daemon 内运行的函数。注意：它会被序列化后发送，不能引用模块里的其他变量或函数。
 * @param {{ command: string, workdir?: string, cwd?: string }} request 本次命令与目录。
 * @param {any} host 执行主机 daemon 上下文。
 */
async function runPowerShell(request, host) {
	if (host.platform !== 'win32') {
		return { kind: 'unsupported', platform: String(host.platform), cwd: host.cwd }
	}
	const base = request.cwd ?? host.cwd
	const cwd = request.workdir === undefined ? base : host.path.resolve(base, request.workdir)
	let isDirectory = false
	try { isDirectory = (await host.fs.stat(cwd)).isDirectory() } catch { /* 下面统一报告 */ }
	if (!isDirectory) return { kind: 'workdir', platform: 'win32', cwd }
	const prefix = "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; "
	let lastError = null
	for (const executable of ['powershell.exe', 'pwsh.exe']) {
		try {
			const result = await host.exec([executable, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', prefix + request.command], { cwd })
			return {
				kind: 'exited',
				platform: 'win32',
				cwd,
				exitCode: result.exitCode,
				signal: result.signal,
				stdout: { text: result.stdout, truncated: result.stdoutTruncated === true },
				stderr: { text: result.stderr, truncated: result.stderrTruncated === true },
			}
		} catch (error) {
			lastError = error
		}
	}
	return { kind: 'spawn-error', platform: 'win32', cwd, message: String(lastError && lastError.message ? lastError.message : lastError) }
}

function renderResult(value) {
	let text = value.stdout.text
	if (value.stderr.text !== '') text += `${text === '' ? '' : '\n'}\n[stderr]\n${value.stderr.text}`
	if (value.stdout.truncated || value.stderr.truncated) text += '\n[output truncated by remote execution host]'
	if (value.exitCode !== 0) text += `\n[exit code: ${value.exitCode === null ? 'null' : value.exitCode}]`
	return [{ type: 'text', text: text === '' ? '(no output)' : text }]
}

/**
 * 创建并注册 remote_powershell 工具。若工具已存在（另一个实例/重复加载）则跳过。
 * @param {any} ctx Cordis 宿主上下文，需要 tools、execHosts、sandboxPolicy（可选）。
 * @returns {{ register: () => () => void } | undefined} 由调用方用 ctx.effect 管理生命周期的注册函数。
 */
export function createRemotePowerShellRegistration(ctx) {
	if (ctx.tools.get('remote_powershell') !== undefined) return undefined
	const runner = ctx.execHosts.define(runPowerShell, { result: runnerResultSchema })
	const definition = {
		name: 'remote_powershell',
		host: 'bound',
		description:
			'Execute a Windows PowerShell command on the selected remote Windows execution host and return stdout/stderr. '
			+ 'Use this only when the selected SSH execution host is a Windows machine: paths like C:\\..., $env:PATH, Python venvs (Scripts\\python.exe) and other tools belong to that Windows host. '
			+ 'Do not use it for local Windows work (use pwsh) or for macOS/Linux remote hosts (use bash). '
			+ 'Each call runs in a fresh non-interactive powershell.exe process; pass workdir instead of cd. '
			+ 'Requires full access permission on the session; Windows remote hosts provide no sandbox runner. '
			+ 'Non-zero exits include [exit code: N].',
		parameters: {
			type: 'object',
			additionalProperties: false,
			required: ['command'],
			properties: {
				description: { type: 'string', description: 'Clear, concise description of what this command does, shown in the UI.' },
				command: { type: 'string', description: 'The Windows PowerShell command to execute on the selected remote Windows host.' },
				workdir: { type: 'string', description: 'Working directory on the remote Windows host. Defaults to the selected remote directory; relative paths resolve against it.' },
			},
		},
		output: {
			schema: {
				type: 'object',
				additionalProperties: false,
				required: ['kind', 'platform', 'cwd', 'exitCode', 'signal', 'stdout', 'stderr'],
				properties: {
					kind: { type: 'string', const: 'exited' },
					platform: { type: 'string', const: 'win32' },
					cwd: { type: 'string' },
					exitCode: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
					signal: { oneOf: [{ type: 'string' }, { type: 'null' }] },
					stdout: {
						type: 'object', additionalProperties: false,
						properties: { text: { type: 'string' }, truncated: { type: 'boolean' } },
					},
					stderr: {
						type: 'object', additionalProperties: false,
						properties: { text: { type: 'string' }, truncated: { type: 'boolean' } },
					},
				},
			},
			render: (_args, value) => renderResult(value),
		},
		async execute(args, exec) {
			if (exec.host === undefined) {
				throw new Error('remote_powershell only runs on the selected remote Windows execution host. For local Windows use pwsh; for a local POSIX host use bash.')
			}
			if (args === null || typeof args !== 'object' || typeof args.command !== 'string' || args.command.trim() === '') {
				throw new Error('remote_powershell requires a non-empty string command.')
			}
			if (args.workdir !== undefined && typeof args.workdir !== 'string') throw new Error('remote_powershell workdir must be a string.')
			const policyService = ctx.get('sandboxPolicy')
			const policy = policyService?.resolve?.(exec.agent === undefined ? {} : { session: exec.agent.session })
			if (policy !== undefined && policy.mode !== 'danger-full-access') {
				throw new Error(`Remote Windows PowerShell requires full access on this session (current mode: ${policy.mode}); Windows remote execution hosts provide no sandbox runner. Ask the user to switch the session permission to full access, then retry.`)
			}
			const result = await runner(exec.host.id, { command: args.command, workdir: args.workdir, cwd: exec.host.cwd }, { signal: exec.signal })
			if (result.kind === 'unsupported') {
				throw new Error(`remote_powershell targets Windows, but the selected remote host runs ${result.platform}. Use the bash tool for POSIX remote hosts.`)
			}
			if (result.kind === 'workdir') throw new Error(`workdir is not a directory on the remote Windows host: ${result.cwd}`)
			if (result.kind === 'spawn-error') throw new Error(`Could not start Windows PowerShell on the remote host (tried powershell.exe and pwsh.exe): ${result.message}`)
			return result
		},
	}
	return { register: () => ctx.tools.register(definition) }
}
