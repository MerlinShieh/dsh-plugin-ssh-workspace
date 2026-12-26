/**
 * SSH 手动输入的解析与 OpenSSH 配置文件生成。纯函数模块，不接触网络与文件系统。
 *
 * 支持两类输入（与 Claude Desktop / VS Code Remote-SSH 的 “Add SSH Host” 习惯一致）：
 *   1. 地址：[user@]hostname[:port] / ssh://user@host:port / 裸 IPv6；
 *   2. ssh 命令：ssh [-p 端口] [-i 私钥] [-l 用户] [-J 跳板] [-o 选项=值] ... user@host。
 *
 * 命令只会被翻译成受控的 Host 配置块，不会把原始字符串交给 shell 执行。
 * @module dsh-plugin-ssh-workspace/ssh-target
 */

/** 用户输入有误或与已有主机冲突。 */
export class SshInputError extends Error {
	/**
	 * @param {string} code 稳定的错误码，供界面区分处理。
	 * @param {string} message 可直接展示的中文说明。
	 * @param {string} [hint] 下一步修复建议。
	 */
	constructor(code, message, hint) {
		super(message)
		this.name = 'SshInputError'
		this.code = code
		if (hint !== undefined) this.hint = hint
	}
}

const ALIAS_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const USER_RE = /^[A-Za-z0-9._\\@-]+$/
const HOST_RE = /^[A-Za-z0-9._:%-]+$/
const OPTION_KEY_RE = /^[A-Za-z][A-Za-z0-9]*$/
const MAX_INPUT_LENGTH = 4096

/**
 * 按常见 shell 引号规则拆分 ssh 命令；Windows 路径中的反斜杠在引号外按字面保留。
 * @param {string} text 单行 SSH 命令。
 * @returns {string[]} token 列表。
 */
export function tokenizeSshCommand(text) {
	const tokens = []
	let current = ''
	let has = false
	let quote = null
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]
		if (quote === "'") {
			if (ch === "'") quote = null
			else current += ch
			has = true
			continue
		}
		if (quote === '"') {
			if (ch === '"') {
				quote = null
			} else if (ch === '\\' && i + 1 < text.length && '"\\$`'.includes(text[i + 1])) {
				current += text[++i]
			} else {
				current += ch
			}
			has = true
			continue
		}
		if (/\s/.test(ch)) {
			if (has) tokens.push(current)
			current = ''
			has = false
			continue
		}
		if (ch === "'" || ch === '"') {
			quote = ch
			has = true
			continue
		}
		// POSIX 会吃掉引号外的反斜杠，但那会破坏 Windows 的 C:\Users\... 路径；这里按字面保留。
		current += ch
		has = true
	}
	if (quote !== null) throw new SshInputError('invalid-input', 'SSH 命令中的引号没有闭合。')
	if (has) tokens.push(current)
	return tokens
}

/**
 * 校验端口号。
 * @param {string | number} value 输入端口。
 * @returns {number} 1..65535 的整数。
 */
export function parsePort(value) {
	const text = String(value).trim()
	if (!/^\d{1,5}$/.test(text)) throw new SshInputError('invalid-port', `端口 "${text}" 不合法，应为 1–65535 的整数。`)
	const port = Number(text)
	if (port < 1 || port > 65535) throw new SshInputError('invalid-port', `端口 ${port} 超出范围，应为 1–65535。`)
	return port
}

/** @param {unknown} value @param {string} label */
function requireNoControl(value, label) {
	if (typeof value !== 'string' || value.length === 0) throw new SshInputError('invalid-input', `${label}不能为空。`)
	if (/[\r\n\0]/.test(value)) throw new SshInputError('invalid-input', `${label}不能包含换行或 NUL 字符。`)
	return value
}

/**
 * 解析 [user@]hostname[:port]、ssh:// 地址或裸 IPv6。
 * @param {string} raw 地址文本。
 * @returns {{ hostName: string, user?: string, port?: number }}
 */
export function parseAddress(raw) {
	const text = raw.trim()
	if (text === '') throw new SshInputError('invalid-input', '请输入 SSH 地址或命令。')
	if (text.length > MAX_INPUT_LENGTH) throw new SshInputError('invalid-input', '输入过长。')
	if (/[\r\n\0]/.test(text)) throw new SshInputError('invalid-input', '地址不能包含换行或 NUL 字符。')

	let user
	let hostName
	let port
	if (/^ssh:\/\//i.test(text)) {
		let url
		try {
			url = new URL(text)
		} catch {
			throw new SshInputError('invalid-address', 'ssh:// 地址无法解析。', '示例：ssh://dev@build.example.com:2222')
		}
		if (url.password !== '') throw new SshInputError('invalid-address', '不支持在地址中写密码；请使用密钥或 ssh-agent。')
		if (url.pathname !== '' && url.pathname !== '/') throw new SshInputError('invalid-address', 'ssh:// 地址不能带路径。')
		if (url.search !== '' || url.hash !== '') throw new SshInputError('invalid-address', 'ssh:// 地址不能带查询参数。')
		hostName = url.hostname
		if (hostName.startsWith('[') && hostName.endsWith(']')) hostName = hostName.slice(1, -1)
		try { user = url.username === '' ? undefined : decodeURIComponent(url.username) } catch { throw new SshInputError('invalid-address', '用户名编码不合法。') }
		port = url.port === '' ? undefined : parsePort(url.port)
	} else {
		let rest = text
		const at = rest.lastIndexOf('@')
		if (at !== -1) {
			if (at === 0 || at === rest.length - 1) throw new SshInputError('invalid-address', 'user@host 地址不完整。')
			user = rest.slice(0, at)
			rest = rest.slice(at + 1)
		}
		if (rest.startsWith('[')) {
			const close = rest.indexOf(']')
			if (close === -1) throw new SshInputError('invalid-address', 'IPv6 地址缺少右方括号。', '示例：[::1]:2222')
			hostName = rest.slice(1, close)
			const tail = rest.slice(close + 1)
			if (tail !== '') {
				if (!tail.startsWith(':')) throw new SshInputError('invalid-address', '方括号后的端口格式不正确。')
				port = parsePort(tail.slice(1))
			}
		} else {
			const firstColon = rest.indexOf(':')
			if (firstColon !== -1 && firstColon === rest.lastIndexOf(':')) {
				const possiblePort = rest.slice(firstColon + 1)
				if (!/^\d+$/.test(possiblePort)) throw new SshInputError('invalid-address', `端口 "${possiblePort}" 不合法。`, 'IPv6 地址请写成 [地址]:端口。')
				hostName = rest.slice(0, firstColon)
				port = parsePort(possiblePort)
			} else {
				hostName = rest
			}
		}
		if (user !== undefined) user = requireNoControl(user, '用户名').trim()
	}
	hostName = hostName.trim()
	if (hostName === '') throw new SshInputError('invalid-address', '主机名不能为空。')
	if (!HOST_RE.test(hostName) || hostName.startsWith('-') || hostName.length > 253) {
		throw new SshInputError('invalid-address', `主机名 "${hostName}" 不合法。`, '只支持域名、IPv4、IPv6 与 ssh:// 地址；不要在这里写选项。')
	}
	if (user !== undefined) {
		if (!USER_RE.test(user)) throw new SshInputError('invalid-address', `用户名 "${user}" 不合法。`)
	}
	return { hostName, ...(user === undefined ? {} : { user }), ...(port === undefined ? {} : { port }) }
}

/**
 * 解析 `-o Key=Value`；已知的 User/Port/IdentityFile/ProxyJump/HostName 会提升为结构化字段。
 * @param {string} token `-o` 后面的值。
 * @param {object} draft 正在构建的候选对象（可变）。
 */
function applyOption(token, draft) {
	const eq = token.indexOf('=')
	if (eq <= 0) throw new SshInputError('invalid-option', `无法解析选项 "${token}"。`, '请使用 -o Key=Value 的写法，例如 -o ServerAliveInterval=30。')
	const key = token.slice(0, eq).trim()
	let value = token.slice(eq + 1).trim()
	if (!OPTION_KEY_RE.test(key)) throw new SshInputError('invalid-option', `选项名 "${key}" 不合法。`)
	if (value === '') throw new SshInputError('invalid-option', `选项 "${key}" 缺少值。`)
	if (/[\r\n\0]/.test(value)) throw new SshInputError('invalid-option', `选项 "${key}" 的值不能包含换行或 NUL。`)
	if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1)
	if (value === '') throw new SshInputError('invalid-option', `选项 "${key}" 缺少值。`)
	const lower = key.toLowerCase()
	if (lower === 'user') return setOnce(draft, 'user', value, '用户名')
	if (lower === 'port') return setOnce(draft, 'port', parsePort(value), '端口')
	if (lower === 'identityfile') {
		draft.identityFiles.push(value)
		return
	}
	if (lower === 'proxyjump') return setOnce(draft, 'proxyJump', value, 'ProxyJump')
	if (lower === 'hostname' || lower === 'host') return setOnce(draft, 'cliHostName', value, 'HostName')
	if (draft.options.some(o => o.key.toLowerCase() === lower && o.value === value)) return
	draft.options.push({ key, value })
}

/** @param {object} draft @param {string} field @param {unknown} value @param {string} label */
function setOnce(draft, field, value, label) {
	if (draft[field] !== undefined && draft[field] !== value) {
		throw new SshInputError('conflicting-options', `${label}被指定了两次且值不同：${draft[field]} 与 ${value}。`)
	}
	draft[field] = value
}

/**
 * 解析 `ssh ...` 命令为结构化连接参数。
 * @param {string} text 完整命令行（以 ssh 开头）。
 * @returns {{ hostName: string, user?: string, port?: number, identityFiles?: string[], proxyJump?: string, options?: {key: string, value: string}[] }}
 */
export function parseSshCommand(text) {
	const tokens = tokenizeSshCommand(text.trim())
	if (tokens.length === 0 || tokens[0].toLowerCase() !== 'ssh') throw new SshInputError('invalid-command', '命令应以 ssh 开头。')
	const draft = { options: [], identityFiles: [], destination: undefined }
	const takeValue = (index, flag, attached) => {
		if (attached !== undefined && attached !== '') return { value: attached, next: index }
		if (index + 1 >= tokens.length) throw new SshInputError('invalid-command', `选项 ${flag} 缺少参数。`)
		return { value: tokens[index + 1], next: index + 1 }
	}
	let afterDoubleDash = false
	for (let i = 1; i < tokens.length; i++) {
		const token = tokens[i]
		if (!afterDoubleDash && token === '--') { afterDoubleDash = true; continue }
		if (!afterDoubleDash && token.startsWith('-') && token.length > 1) {
			if (/^-[vqT]+$/.test(token)) continue
			if (token === '-4') { draft.options.push({ key: 'AddressFamily', value: 'inet' }); continue }
			if (token === '-6') { draft.options.push({ key: 'AddressFamily', value: 'inet6' }); continue }
			if (token === '-A') { draft.options.push({ key: 'ForwardAgent', value: 'yes' }); continue }
			if (token === '-C') { draft.options.push({ key: 'Compression', value: 'yes' }); continue }
			const flag = token[1]
			if ('pilJo'.includes(flag)) {
				const attached = token.length > 2 ? token.slice(2) : undefined
				const taken = takeValue(i, `-${flag}`, attached)
				i = taken.next
				if (flag === 'p') setOnce(draft, 'port', parsePort(taken.value), '端口')
				else if (flag === 'i') draft.identityFiles.push(taken.value)
				else if (flag === 'l') setOnce(draft, 'user', taken.value, '用户名')
				else if (flag === 'J') setOnce(draft, 'proxyJump', taken.value, 'ProxyJump')
				else applyOption(taken.value, draft)
				continue
			}
			throw new SshInputError('unsupported-option', `暂不支持命令选项 ${token}。`, '只支持 -p、-i、-l、-J、-o 等常用选项；其他设置请写进 ~/.ssh/config 的 Host 块后直接输入别名。')
		}
		if (draft.destination !== undefined) throw new SshInputError('invalid-command', 'ssh 命令只能指定一个目标主机。', '含空格的路径或参数请使用引号。')
		draft.destination = token
	}
	if (draft.destination === undefined) throw new SshInputError('invalid-command', 'ssh 命令缺少目标主机。', '示例：ssh -p 2222 -i ~/.ssh/id_ed25519 dev@build.example.com')
	const destination = parseAddress(draft.destination)
	for (const value of draft.identityFiles) {
		if (typeof value !== 'string' || value.trim() === '' || /[\r\n\0]/.test(value)) throw new SshInputError('invalid-option', '私钥路径不合法。')
	}
	if (draft.proxyJump !== undefined) requireNoControl(draft.proxyJump, 'ProxyJump')
	if (draft.cliHostName !== undefined) {
		// -o HostName=... 覆盖目标地址里的主机名；别名仍由最终 HostName 推导。
		const override = parseAddress(draft.cliHostName)
		destination.hostName = override.hostName
		if (override.user !== undefined) setOnce(draft, 'user', override.user, '用户名')
		if (override.port !== undefined) setOnce(draft, 'port', override.port, '端口')
	}
	if (draft.user !== undefined && destination.user !== undefined && draft.user !== destination.user) {
		throw new SshInputError('conflicting-options', `用户名被指定了两次且值不同：${draft.user} 与 ${destination.user}。`)
	}
	if (draft.port !== undefined && destination.port !== undefined && draft.port !== destination.port) {
		throw new SshInputError('conflicting-options', `端口被指定了两次且值不同：${draft.port} 与 ${destination.port}。`)
	}
	const user = destination.user ?? draft.user
	const port = destination.port ?? draft.port
	if (user !== undefined && !USER_RE.test(user)) throw new SshInputError('invalid-option', `用户名 "${user}" 不合法。`)
	if (draft.proxyJump !== undefined && !HOST_RE.test(draft.proxyJump.split(',')[0].replace(/^ssh:\/\//, '').split('@').pop())) {
		// ProxyJump 可能是 user@host:port，做宽松检查即可；错误最终也会由 ssh 报告。
		if (draft.proxyJump.trim() === '') throw new SshInputError('invalid-option', 'ProxyJump 不能为空。')
	}
	const uniqueIdentity = [...new Set(draft.identityFiles)]
	return {
		hostName: destination.hostName,
		...(user === undefined ? {} : { user }),
		...(port === undefined ? {} : { port }),
		...(uniqueIdentity.length === 0 ? {} : { identityFiles: uniqueIdentity }),
		...(draft.proxyJump === undefined ? {} : { proxyJump: draft.proxyJump }),
		...(draft.options.length === 0 ? {} : { options: draft.options }),
	}
}

/**
 * 解析手动输入：以 ssh 开头按命令解析，否则按地址解析。
 * @param {string} raw 用户输入。
 */
export function parseManualInput(raw) {
	const text = String(raw ?? '').trim()
	if (text === '') throw new SshInputError('invalid-input', '请输入 SSH 地址或命令。')
	if (text.length > MAX_INPUT_LENGTH) throw new SshInputError('invalid-input', '输入过长。')
	if (/[\r\n\0]/.test(text)) throw new SshInputError('invalid-input', '输入不能包含换行或 NUL 字符。')
	if (/^ssh(?:\s|$)/i.test(text)) return parseSshCommand(text)
	return parseAddress(text)
}

/**
 * 根据主机名推导一个可读、可用作 OpenSSH Host 别名的候选。
 * @param {string} hostName 目标主机名。
 * @param {Set<string>} taken 已占用别名（小写）。
 * @returns {string} 唯一别名。
 */
export function deriveAlias(hostName, taken) {
	let base = hostName.replace(/^\[|\]$/g, '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+/, '').replace(/[-.]+$/, '').slice(0, 40)
	if (base === '') base = 'ssh-host'
	if (!/^[a-z0-9]/.test(base)) base = `ssh-${base}`
	let candidate = base
	for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${base.slice(0, 50)}-${n}`
	return candidate
}

/**
 * 把原始输入变成可保存的主机记录。
 * @param {string} raw 用户输入的地址或 ssh 命令。
 * @param {{ alias?: string, takenAliases?: Iterable<string> }} [options]
 * @returns {{ alias: string, input: string, hostName: string, user?: string, port?: number, identityFiles?: string[], proxyJump?: string, options?: {key: string, value: string}[] }}
 */
export function createManualRecord(raw, options = {}) {
	const parsed = parseManualInput(raw)
	const taken = new Set([...options.takenAliases ?? []].map(a => String(a).toLowerCase()))
	const requested = options.alias === undefined ? '' : String(options.alias).trim()
	let alias
	if (requested !== '') {
		if (!ALIAS_RE.test(requested)) throw new SshInputError('invalid-alias', `别名 "${requested}" 不合法。`, '别名只能包含字母、数字、点、下划线和连字符，以字母或数字开头，最长 64 个字符。')
		if (taken.has(requested.toLowerCase())) {
			throw new SshInputError('alias-exists', `别名 "${requested}" 已存在。`, '换一个别名；如果它来自 ~/.ssh/config，直接在下方的“来自 SSH 配置”列表中检测即可。')
		}
		alias = requested
	} else {
		if (taken.has(parsed.hostName.toLowerCase())) {
			throw new SshInputError('alias-exists', `“${parsed.hostName}” 已是 SSH 配置里可用的主机别名，请直接从主机列表选择并检测，无需重复添加。`, '如需在同一台机器上保存一份不同的手动配置，请显式填写另一个别名，或使用带端口的地址形式。')
		}
		alias = deriveAlias(parsed.hostName, taken)
	}
	return { alias, input: String(raw).trim(), ...parsed }
}

/**
 * 配置值需要时加双引号；已拒绝换行与 NUL。
 * @param {string} value 原值。
 */
function quoteConfigValue(value) {
	const text = String(value)
	if (text.length === 0) throw new SshInputError('invalid-input', '配置值不能为空。')
	if (/[\r\n\0]/.test(text)) throw new SshInputError('invalid-input', '配置值不能包含换行或 NUL。')
	if (!/[\s"'\\#]/.test(text)) return text
	return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/**
 * 渲染一个 Host 块。
 * @param {object} record 手动主机记录。
 * @returns {string[]} 配置行。
 */
export function renderHostBlock(record) {
	if (!ALIAS_RE.test(record.alias)) throw new SshInputError('invalid-alias', `别名 "${record.alias}" 不合法。`)
	if (!HOST_RE.test(record.hostName)) throw new SshInputError('invalid-input', `主机名 "${record.hostName}" 不合法。`)
	const lines = [`Host ${record.alias}`, `    HostName ${quoteConfigValue(record.hostName)}`]
	if (record.user !== undefined) lines.push(`    User ${quoteConfigValue(record.user)}`)
	if (record.port !== undefined) lines.push(`    Port ${parsePort(record.port)}`)
	for (const file of record.identityFiles ?? []) lines.push(`    IdentityFile ${quoteConfigValue(file)}`)
	if (record.proxyJump !== undefined) lines.push(`    ProxyJump ${quoteConfigValue(record.proxyJump)}`)
	for (const option of record.options ?? []) {
		if (!OPTION_KEY_RE.test(option.key)) throw new SshInputError('invalid-option', `选项名 "${option.key}" 不合法。`)
		lines.push(`    ${option.key} ${quoteConfigValue(option.value)}`)
	}
	return lines
}

/**
 * 渲染交给 DSH exec-host-ssh-config 的托管配置：先放手动 Host 块（覆盖用户配置里的全局默认），
 * 再 Include 用户自己的 ~/.ssh/config。用户原文件永远不被修改。
 * @param {object[]} records 手动主机记录。
 * @param {string} userConfigPath 用户 OpenSSH 配置文件绝对路径。
 * @returns {string} 完整配置文件文本。
 */
export function renderManagedConfig(records, userConfigPath) {
	const lines = [
		'# 本文件由 dsh-plugin-ssh-workspace 自动生成，请勿手工编辑；修改会在下次写入时被覆盖。',
		'# 手动添加的主机放在前面，以便其显式设置优先于用户配置中的 Host * 默认值。',
		'',
	]
	for (const record of records) {
		lines.push(...renderHostBlock(record), '')
	}
	// OpenSSH 接受正斜杠路径（包括 Windows）；统一写法避免 YAML/Include 里的反斜杠转义问题。
	const includePath = userConfigPath.replace(/\\/g, '/')
	lines.push(`Include ${quoteConfigValue(includePath)}`, '')
	return lines.join('\n')
}

/**
 * 供界面显示的连接摘要，绝不包含私钥内容。
 * @param {object} record 手动记录。
 */
export function describeRecord(record) {
	const authority = `${record.user === undefined ? '' : `${record.user}@`}${record.hostName}${record.port === undefined ? '' : `:${record.port}`}`
	return { authority, input: record.input, identityFiles: record.identityFiles ?? [], proxyJump: record.proxyJump ?? null }
}
