/**
 * dsh-plugin-ssh-workspace —— 宿主半区。
 *
 * 把随 DSH 安装的执行主机组件接成一个通用的 SSH 远程工作区：
 *   - 由官方 exec-host-ssh-config 持续发现 ~/.ssh/config（含 Include）里的全部具体 Host 别名；
 *   - 本插件把用户手动添加的地址/ssh 命令翻译成 Host 块，写进托管配置并 Include 用户原配置，
 *     因此不会改动用户已有的 SSH 配置文件；
 *   - 设置页通过受信任回环 API 列出主机、检测草稿、保存/删除手动主机，并调用官方执行主机
 *     注册表做完整的 DSH 连接校验；
 *   - 宿主侧 V8 帧降级（见 v8-compat.js）让 DSH Desktop 能直连官方 Node 24/26，无需远端垫片。
 *
 * @module dsh-plugin-ssh-workspace
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, mkdtempSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { ensureSerializeCompat } from './v8-compat.js'
import { SshInputError, createManualRecord, describeRecord, renderManagedConfig } from './ssh-target.js'
import { runSshProbe } from './ssh-probe.js'
import { createRemotePowerShellRegistration } from './remote-powershell.js'

/** 插件身份（Cordis loader 条目与浏览器模块 id）。 */
export const name = 'dsh-plugin-ssh-workspace'
/** 设置页 RPC、主机校验，以及远端 shell 的运行时上下文与本地误用防护。 */
export const inject = ['webServer', 'execHosts', 'systemPrompt', 'toolExecHosts', 'tools']

const API_PREFIX = '/dsh-plugin-ssh-workspace/api'
const MAX_BODY_BYTES = 32 * 1024
const PROBE_TIMEOUT_MS = 20_000
const REGISTRATION_TIMEOUT_MS = 5_000
const DSH_TEST_TIMEOUT_MS = 180_000
const STORE_VERSION = 1

/** 解析 DSH 主目录：优先 DSH_HOME，其次 ~/.dsh（与参考插件 / 官方约定一致）。 */
function dshHome() {
	const fromEnv = process.env.DSH_HOME
	return fromEnv !== undefined && fromEnv.trim() !== '' ? resolve(fromEnv.trim()) : join(homedir(), '.dsh')
}

function resolvePaths() {
	const dataDir = join(dshHome(), 'dsh-plugin-ssh-workspace')
	return {
		dataDir,
		manualFile: join(dataDir, 'manual-hosts.json'),
		managedFile: join(dataDir, 'ssh_config'),
		userConfig: join(homedir(), '.ssh', 'config'),
	}
}

const paths = resolvePaths()
const compat = ensureSerializeCompat()
const sleep = ms => new Promise(r => setTimeout(r, ms))

/** 已成功握手过的执行主机平台（win32 / darwin / linux）。仅在内存中缓存，用于切换模型上下文。 */
const platformCache = new Map()
const platformPending = new Map()

/**
 * 后台探测某个已注册执行主机的平台并写入缓存。模型上下文读取是同步的：首次选中未知平台的主机
 * 时先给出“平台待探测 + 两套规则”，探测完成后下一次请求就会得到精确的 Windows/POSIX 提示。
 * 同一主机只保留一个在途探测，失败静默（不阻断模型请求），下次上下文读取仍可重试。
 */
function rememberPlatform(handle, platform) {
	if (typeof platform === 'string' && platform !== '') platformCache.set(handle, platform)
}

function probePlatformInBackground(ctx, handle) {
	if (platformCache.has(handle) || platformPending.has(handle)) return
	let registry
	try { registry = ctx.get('execHosts') } catch { return }
	if (registry === undefined) return
	const pending = Promise.resolve()
		.then(() => registry.capabilities(registry.handle(handle), { signal: AbortSignal.timeout(180_000) }))
		.then(caps => rememberPlatform(handle, caps?.platform))
		.catch(() => {})
		.finally(() => { platformPending.delete(handle) })
	platformPending.set(handle, pending)
}

function atomicWrite(file, text) {
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
	const temp = `${file}.tmp-${process.pid}-${Date.now()}`
	writeFileSync(temp, text, { encoding: 'utf8', mode: 0o600 })
	renameSync(temp, file)
}

/** 只保留本插件自己写入的字段，拒绝被外部改坏的数据进入配置渲染。 */
function normalizeStoredRecord(raw) {
	if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
	if (typeof raw.alias !== 'string' || typeof raw.hostName !== 'string') return null
	const record = {
		alias: raw.alias,
		input: typeof raw.input === 'string' ? raw.input : '',
		hostName: raw.hostName,
	}
	if (typeof raw.user === 'string') record.user = raw.user
	if (Number.isInteger(raw.port)) record.port = raw.port
	if (Array.isArray(raw.identityFiles) && raw.identityFiles.every(v => typeof v === 'string')) record.identityFiles = raw.identityFiles
	if (typeof raw.proxyJump === 'string') record.proxyJump = raw.proxyJump
	if (Array.isArray(raw.options) && raw.options.every(v => v !== null && typeof v === 'object' && typeof v.key === 'string' && typeof v.value === 'string')) {
		record.options = raw.options.map(v => ({ key: v.key, value: v.value }))
	}
	return record
}

/** 读取手动主机文件；损坏时返回空集和问题描述，不抛异常阻断插件加载。 */
function loadManualHosts() {
	if (!existsSync(paths.manualFile)) return { hosts: [], problem: null }
	try {
		const parsed = JSON.parse(readFileSync(paths.manualFile, 'utf8'))
		if (parsed === null || typeof parsed !== 'object' || parsed.version !== STORE_VERSION || !Array.isArray(parsed.hosts)) {
			throw new Error('manual-hosts.json 的结构不是受支持的 v1 格式')
		}
		const hosts = []
		const seen = new Set()
		for (const raw of parsed.hosts) {
			const record = normalizeStoredRecord(raw)
			if (record === null) throw new Error('manual-hosts.json 含有无法识别的主机记录')
			if (seen.has(record.alias.toLowerCase())) throw new Error(`manual-hosts.json 中别名 ${record.alias} 重复`)
			seen.add(record.alias.toLowerCase())
			hosts.push(record)
		}
		return { hosts, problem: null }
	} catch (error) {
		return { hosts: [], problem: `手动主机文件无法读取：${error instanceof Error ? error.message : String(error)}` }
	}
}

function backupBrokenStore() {
	try {
		if (!existsSync(paths.manualFile)) return
		const backup = `${paths.manualFile}.corrupt-${Date.now()}`
		renameSync(paths.manualFile, backup)
		console.error(`[dsh-plugin-ssh-workspace] 手动主机文件损坏，已备份到 ${backup}`)
	} catch (error) {
		console.error('[dsh-plugin-ssh-workspace] 无法备份损坏的手动主机文件：', error)
	}
}

let storeProblem = null
const loadedStore = loadManualHosts()
let manualHosts = loadedStore.hosts
if (loadedStore.problem !== null) {
	storeProblem = loadedStore.problem
	backupBrokenStore()
}

/** 渲染并写入托管 SSH 配置；内容相同时不触碰文件，避免热重载时无谓触发发现 watcher。 */
function writeManagedConfig(hosts) {
	const text = renderManagedConfig(hosts, paths.userConfig)
	let current
	try { current = existsSync(paths.managedFile) ? readFileSync(paths.managedFile, 'utf8') : undefined } catch { current = undefined }
	if (current !== text) atomicWrite(paths.managedFile, text)
}

function saveManualHosts(next) {
	atomicWrite(paths.manualFile, `${JSON.stringify({ version: STORE_VERSION, hosts: next }, null, 2)}\n`)
	manualHosts = next
	storeProblem = null
	try {
		writeManagedConfig(next)
	} catch (error) {
		// 手动记录已保存；托管配置会在下次插件加载时重写。
		console.error('[dsh-plugin-ssh-workspace] 写入托管 SSH 配置失败：', error)
		throw error
	}
}

// 必须在官方 exec-host-ssh-config 行加载前保证托管配置存在（自定义 file 缺失会加载失败）。
// 模块导入先于 Cordis apply；补丁里本插件行也排在 exec-host-ssh-config 之前。
try {
	writeManagedConfig(manualHosts)
} catch (error) {
	console.error('[dsh-plugin-ssh-workspace] 初始化托管 SSH 配置失败：', error)
}

// ── HTTP 信任栅栏（与 dsh-plugin-restart-control 相同的回环 + 同源策略） ──────────

function parseAuthority(authority) {
	try { return new URL(`http://${authority}`) } catch { return undefined }
}

function isLoopbackHostname(hostname) {
	if (hostname === 'localhost' || hostname === '[::1]') return true
	const parts = hostname.split('.')
	return parts.length === 4 && parts[0] === '127' && parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255)
}

function canonicalAuthority(entry, entryUrl) {
	const port = entryUrl.port !== '' ? entryUrl.port : new URL(`https://${entry}`).port
	return port === '' ? entryUrl.hostname : `${entryUrl.hostname}:${port}`
}

function assertTrustedAuthority(entry) {
	const entryUrl = parseAuthority(entry)
	if (entryUrl !== undefined && canonicalAuthority(entry, entryUrl) === String(entry).toLowerCase()) return
	throw new Error(`dsh-plugin-ssh-workspace: trustedHosts entry ${JSON.stringify(entry)} is not a bare host[:port] authority`)
}

function isTrustedAuthority(hostUrl, trustedHosts) {
	return trustedHosts.some(entry => {
		assertTrustedAuthority(entry)
		const entryUrl = parseAuthority(entry)
		if (entryUrl === undefined) return false
		return canonicalAuthority(entry, entryUrl) === entryUrl.hostname
			? entryUrl.hostname === hostUrl.hostname
			: entryUrl.host === hostUrl.host
	})
}

function readTrustedHosts(ctx) {
	try {
		const runtime = ctx.get('webRuntime')
		if (runtime !== undefined && Array.isArray(runtime.trustedHosts)) return runtime.trustedHosts
	} catch { /* 新版 DSH 无此服务，属正常路径 */ }
	return []
}

function isTrustedApiRequest(req, trustedHosts) {
	const host = typeof req.headers.host === 'string' ? req.headers.host : undefined
	if (host === undefined) return false
	const hostUrl = parseAuthority(host)
	if (hostUrl === undefined) return false
	if (!isLoopbackHostname(hostUrl.hostname) && !isTrustedAuthority(hostUrl, trustedHosts)) return false
	if (req.headers['sec-fetch-site'] === 'cross-site') return false
	const origin = req.headers.origin
	if (origin === undefined) return true
	try { return new URL(origin).host === hostUrl.host } catch { return false }
}

// ── JSON 收发 ────────────────────────────────────────────────────────────────

const PAYLOAD_TOO_LARGE = Symbol('payload-too-large')

function readJsonBody(req) {
	return new Promise(resolve => {
		const chunks = []
		let size = 0
		let aborted = false
		req.on('data', chunk => {
			size += chunk.length
			if (size > MAX_BODY_BYTES && !aborted) {
				aborted = true
				req.destroy()
				resolve(PAYLOAD_TOO_LARGE)
				return
			}
			if (!aborted) chunks.push(chunk)
		})
		req.on('end', () => {
			if (aborted) return
			try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch { resolve(null) }
		})
		req.on('error', () => { if (!aborted) resolve(null) })
	})
}

function writeJson(res, status, value) {
	res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
	res.end(JSON.stringify(value))
}

function sendOk(res, value) { writeJson(res, 200, { ok: true, value }) }

function sendFail(res, status, code, message, hint) {
	writeJson(res, status, { ok: false, error: { code, message, ...(hint === undefined ? {} : { hint }) } })
}

// ── 主机管理 ────────────────────────────────────────────────────────────────

/** 所有已占用别名（配置发现的 + 手动保存的），统一小写比较。 */
function takenAliases(ctx) {
	const set = new Set()
	const registry = ctx.get('execHosts')
	for (const info of registry?.list?.() ?? []) {
		if (info.handle.startsWith('ssh-')) set.add(info.handle.slice(4).toLowerCase())
		else set.add(String(info.displayName).toLowerCase())
	}
	for (const record of manualHosts) set.add(record.alias.toLowerCase())
	return set
}

function aliasFromHandle(handle) {
	return handle.startsWith('ssh-') ? handle.slice(4) : handle
}

function snapshot(ctx) {
	const registry = ctx.get('execHosts')
	const registered = registry?.list?.() ?? []
	const manualByAlias = new Map(manualHosts.map(r => [r.alias, r]))
	const hosts = []
	const seenManual = new Set()
	for (const info of registered) {
		const alias = aliasFromHandle(info.handle)
		const record = manualByAlias.get(alias)
		if (record !== undefined) seenManual.add(alias)
		hosts.push({
			handle: info.handle,
			alias,
			displayName: info.displayName,
			source: record === undefined ? 'ssh-config' : 'manual',
			registered: true,
			detail: record === undefined ? null : describeRecord(record),
		})
	}
	for (const record of manualHosts) {
		if (seenManual.has(record.alias)) continue
		hosts.push({
			handle: `ssh-${record.alias}`,
			alias: record.alias,
			displayName: record.alias,
			source: 'manual',
			registered: false,
			detail: describeRecord(record),
		})
	}
	return {
		compat,
		sshConfig: { path: paths.userConfig, exists: existsSync(paths.userConfig) },
		managedConfig: paths.managedFile,
		hosts,
		problem: storeProblem,
	}
}

/** 等待官方发现提供方把新主机注册进执行主机注册表。 */
async function waitForRegistration(ctx, alias, present) {
	const handle = `ssh-${alias}`
	const deadline = Date.now() + REGISTRATION_TIMEOUT_MS
	for (;;) {
		const has = (ctx.get('execHosts')?.list?.() ?? []).some(info => info.handle === handle)
		if (has === present) return true
		if (Date.now() >= deadline) return false
		await sleep(100)
	}
}

let mutationTail = Promise.resolve()
function enqueueMutation(task) {
	const run = mutationTail.then(task, task)
	mutationTail = run.then(() => undefined, () => undefined)
	return run
}

/** 用临时配置文件和真实 ssh 做一次草稿探测；临时目录总会被清理。 */
async function probeRecord(record) {
	const dir = mkdtempSync(join(tmpdir(), 'dsh-ssh-workspace-probe-'))
	const file = join(dir, 'ssh_config')
	try {
		writeFileSync(file, renderManagedConfig([record], paths.userConfig), 'utf8')
		return await runSshProbe({ alias: record.alias, configFile: file, timeoutMs: PROBE_TIMEOUT_MS })
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

/** 把 SSH 探测结果映射为界面使用的稳定形状。 */
function probeFailure(result, stage = 'ssh') {
	return {
		status: 'failed',
		stage,
		code: result.code,
		message: result.message,
		...(result.hint === undefined ? {} : { hint: result.hint }),
		...(result.detail === undefined || result.detail === '' ? {} : { detail: result.detail }),
		latencyMs: result.latencyMs,
	}
}

function hintForDshFailure(code) {
	switch (code) {
		case 'EXEC_HOST_SSH_HOST_KEY_UNTRUSTED':
			return '主机密钥未被 DSH 信任：先在本机终端执行 ssh <别名> 核对指纹并写入 known_hosts，然后重试。'
		case 'EXEC_HOST_SSH_NODE_NOT_FOUND':
		case 'EXEC_HOST_SSH_NODE_UNSUPPORTED':
		case 'EXEC_HOST_SSH_NODE_BOOTSTRAP_FAILED':
		case 'EXEC_HOST_SSH_BOOTSTRAP_FAILED':
		case 'EXEC_HOST_SSH_DEPENDENCY_MISSING':
			return '远端首次准备受管 Node 或执行守护进程失败：确认远端能访问 nodejs.org / npmmirror.com，或检查远端 ~/.cache/dsh 的写入权限与 curl/tar 是否存在。'
		case 'EXEC_HOST_UNREACHABLE':
		case 'EXEC_HOST_OUTCOME_UNKNOWN':
			return 'SSH 探测与 DSH 连接结果不一致：连接可能在守护进程启动阶段断开，请重试并检查远端网络与 sshd 日志。'
		case 'EXEC_HOST_DAEMON_UPGRADE_REQUIRED':
		case 'EXEC_HOST_SSH_DAEMON_INCOMPATIBLE':
			return '远端已有其他版本的 DSH 执行守护进程。按错误提示处理或清理 ~/.cache/dsh/daemon 后重试。'
		default:
			return 'SSH 与命令可达性已通过，但 DSH 执行主机未能完成连接；请查看原始错误并在重试前排除远端运行时问题。'
	}
}

/**
 * 检测一个已注册主机：先跑真实 ssh 探测，再走官方 execHosts.capabilities 完成 DSH 守护进程级校验。
 * 任何失败都作为结构化结果返回（HTTP 200），不抛出，以便界面区分阶段和展示建议。
 */
async function testRegisteredHost(ctx, handle) {
	const registry = ctx.get('execHosts')
	const info = (registry?.list?.() ?? []).find(entry => entry.handle === handle)
	if (info === undefined) {
		return { status: 'failed', stage: 'registration', code: 'unknown-host', message: `主机 ${handle} 当前未注册（可能配置刚被修改或发现失败）。`, hint: '点击“刷新”查看最新主机列表；若它来自 ~/.ssh/config，请检查该文件语法。' }
	}
	if (!existsSync(paths.managedFile)) {
		return { status: 'failed', stage: 'registration', code: 'config-missing', message: '托管 SSH 配置不存在。', hint: '重新启用本插件会重建托管配置。' }
	}
	const alias = aliasFromHandle(info.handle)
	const sshResult = await runSshProbe({ alias, configFile: paths.managedFile, timeoutMs: PROBE_TIMEOUT_MS })
	if (!sshResult.ok) return { ...probeFailure(sshResult, 'ssh'), alias, handle: info.handle }
	const started = Date.now()
	try {
		const caps = await registry.capabilities(registry.handle(info.handle), { signal: AbortSignal.timeout(DSH_TEST_TIMEOUT_MS) })
		rememberPlatform(info.handle, caps.platform)
		return {
			status: 'ok',
			stage: 'dsh',
			alias,
			handle: info.handle,
			ssh: sshResult.remote,
			sshLatencyMs: sshResult.latencyMs,
			dsh: { platform: caps.platform, home: caps.home, cwd: caps.cwd, sandbox: caps.sandbox },
			dshLatencyMs: Date.now() - started,
		}
	} catch (error) {
		return {
			status: 'failed',
			stage: 'dsh',
			alias,
			handle: info.handle,
			ssh: sshResult.remote,
			sshLatencyMs: sshResult.latencyMs,
			code: typeof error?.code === 'string' ? error.code : 'exec-host-failed',
			message: error instanceof Error ? error.message : String(error),
			hint: hintForDshFailure(error?.code),
			dshLatencyMs: Date.now() - started,
		}
	}
}

async function testTarget(ctx, payload) {
	if (payload.mode === 'host') {
		if (typeof payload.handle !== 'string' || payload.handle === '') throw new SshInputError('invalid-request', '缺少要检测的主机 handle。')
		return await testRegisteredHost(ctx, payload.handle)
	}
	if (payload.mode === 'draft') {
		let record
		try {
			record = createManualRecord(payload.input, { alias: payload.alias, takenAliases: takenAliases(ctx) })
		} catch (error) {
			if (error instanceof SshInputError) return { status: 'failed', stage: 'input', code: error.code, message: error.message, ...(error.hint === undefined ? {} : { hint: error.hint }) }
			throw error
		}
		const result = await probeRecord(record)
		if (!result.ok) return probeFailure(result, 'ssh')
		return {
			status: 'ok',
			stage: 'ssh',
			alias: record.alias,
			candidate: { alias: record.alias, detail: describeRecord(record) },
			ssh: result.remote,
			latencyMs: result.latencyMs,
		}
	}
	throw new SshInputError('invalid-request', '未知的检测模式，应为 draft 或 host。')
}

async function addManualHost(ctx, payload) {
	if (typeof payload.input !== 'string') throw new SshInputError('invalid-input', '缺少要添加的 SSH 地址或命令。')
	return await enqueueMutation(async () => {
		const record = createManualRecord(payload.input, { alias: typeof payload.alias === 'string' ? payload.alias : undefined, takenAliases: takenAliases(ctx) })
		const result = await probeRecord(record)
		if (!result.ok) return { status: 'failed', ...probeFailure(result, 'ssh'), alias: record.alias }
		const before = manualHosts
		const next = [...before, record]
		saveManualHosts(next)
		let registered = await waitForRegistration(ctx, record.alias, true)
		if (!registered) {
			// 发现 watcher 偶尔会更慢；再等一个窗口，随后如实报告尚未注册。
			await sleep(500)
			registered = (ctx.get('execHosts')?.list?.() ?? []).some(info => info.handle === `ssh-${record.alias}`)
		}
		return {
			status: 'ok',
			aliases: { alias: record.alias, handle: `ssh-${record.alias}` },
			registered,
			ssh: result.remote,
			sshLatencyMs: result.latencyMs,
			detail: describeRecord(record),
			snapshot: snapshot(ctx),
		}
	})
}

async function removeManualHost(ctx, payload) {
	const alias = typeof payload.alias === 'string' ? payload.alias : ''
	return await enqueueMutation(async () => {
		if (!manualHosts.some(record => record.alias === alias)) {
			throw new SshInputError('not-found', `没有名为 "${alias}" 的手动添加主机。`, '来自 ~/.ssh/config 的主机请直接编辑原配置文件，本插件不会修改它。')
		}
		saveManualHosts(manualHosts.filter(record => record.alias !== alias))
		const unregistered = await waitForRegistration(ctx, alias, false)
		return { status: 'ok', alias, unregistered, snapshot: snapshot(ctx) }
	})
}

// ── 路由 ────────────────────────────────────────────────────────────────────

async function handleApi(ctx, req, res) {
	if (req.method !== 'POST') {
		sendFail(res, 405, 'method-not-allowed', '只接受 POST 请求。')
		return
	}
	const payload = await readJsonBody(req)
	if (payload === PAYLOAD_TOO_LARGE) {
		sendFail(res, 413, 'payload-too-large', '请求体过大。')
		return
	}
	if (payload === null || typeof payload !== 'object' || Array.isArray(payload) || typeof payload.method !== 'string') {
		sendFail(res, 400, 'bad-request', '请求体不是有效的 JSON 对象。')
		return
	}
	switch (payload.method) {
		case 'state':
			sendOk(res, snapshot(ctx))
			return
		case 'test':
			sendOk(res, await testTarget(ctx, payload))
			return
		case 'add':
			sendOk(res, await addManualHost(ctx, payload))
			return
		case 'remove':
			sendOk(res, await removeManualHost(ctx, payload))
			return
		default:
			sendFail(res, 404, 'not-found', `unknown method "${payload.method}"`)
	}
}

/**
 * 挂载宿主半区：注册设置页使用的回环 API。
 * @param {any} ctx Cordis 宿主上下文。
 */
export function apply(ctx) {
	if (storeProblem !== null) ctx.logger?.warn?.('[dsh-plugin-ssh-workspace] %s', storeProblem)
	ctx.effect(() => ctx.webServer.register({
		kind: 'prefix',
		path: API_PREFIX,
		handler: async (req, res) => {
			if (!isTrustedApiRequest(req, readTrustedHosts(ctx))) {
				sendFail(res, 403, 'forbidden', 'forbidden')
				return
			}
			try {
				await handleApi(ctx, req, res)
			} catch (error) {
				if (error instanceof SshInputError) {
					sendFail(res, error.code === 'not-found' ? 404 : 400, error.code, error.message, error.hint)
					return
				}
				console.error('[dsh-plugin-ssh-workspace] API error:', error)
				if (!res.headersSent) sendFail(res, 500, 'internal', '插件内部错误；详情见 DSH 日志。')
			}
		},
	}), 'dsh-plugin-ssh-workspace: settings API')

	// 选择了远端执行主机时，提醒模型：文件系统、PATH、Python/venv 与工具链都属于远端主机，
	// 不能把本机路径或 shell 方言带过去。平台已知时给出精确的 POSIX 或 Windows 规则；未知时先在后台探测。
	ctx.effect(() => ctx.systemPrompt.context({
		name: 'ssh-workspace:remote-platform',
		order: ctx.systemPrompt.getContextOrder('WORKING_DIRECTORY') + 2,
		required: true,
		interpolate: false,
		text: ({ agent }) => {
			if (agent === undefined) return ''
			const selected = ctx.toolExecHosts.selectionOf(agent.session)
			if (selected === undefined) return ''
			const platform = platformCache.get(selected.host)
			if (platform === undefined) probePlatformInBackground(ctx, selected.host)
			const header = `Tool calls run on the remote SSH host ${JSON.stringify(selected.host)} in directory ${JSON.stringify(selected.cwd)}. Its filesystem, PATH, Python interpreters, virtual environments, compilers and other tools belong to that remote host — never to the local machine. Local pwsh never runs remotely. Relative file-tool paths resolve against the selected remote directory.`
			if (platform === 'win32') {
				return `${header} That remote host is Windows: use Windows PowerShell syntax, drive paths such as C:\\\\..., $env:NAME variables and the remote host's own PATH and Python/venv executables (for example <venv>\\\\Scripts\\\\python.exe). Use the remote_powershell tool for remote shell commands; bash is for POSIX hosts and does not run on a Windows destination.`
			}
			if (platform !== undefined) {
				return `${header} That remote host is POSIX (${platform}): use POSIX shell syntax, /-based absolute paths and remote executables such as its own python3 or <remote-venv>/bin/python. Use the bash tool for remote shell commands; do not use Windows drive paths, PowerShell cmdlets or remote_powershell on a POSIX host.`
			}
			return `${header} Its exact platform is being detected in the background. If it is macOS or Linux, use the bash tool with POSIX syntax and / paths; if it is Windows, use the remote_powershell tool with PowerShell syntax, C:\\\\ paths, $env:NAME and Scripts\\\\python.exe. Do not use local Windows or local POSIX assumptions for the remote host.`
		},
	}), 'dsh-plugin-ssh-workspace: remote platform runtime context')

	// remote_powershell 为 Windows 远端提供 PowerShell 入口（官方 bash 不支持 win32 远端，官方 pwsh 只支持本地）。
	const remotePowerShell = createRemotePowerShellRegistration(ctx)
	if (remotePowerShell !== undefined) {
		ctx.effect(() => remotePowerShell.register(), 'dsh-plugin-ssh-workspace: remote PowerShell tool')
	}

	// Windows 上补挂的官方 bash 工具只用于远端 POSIX 主机。防止模型在本地误把 Bash 命令交给本机
	// PowerShell 执行器；同时把远端调用 pwsh 的失败原因说得更直接。POSIX 主机没有这个限制。
	if (process.platform === 'win32') {
		ctx.effect(() => ctx.tools.guard(execution => {
			if (execution.host === undefined) {
				if (execution.name === 'bash') {
					return 'The bash tool in this Windows profile is for a selected remote POSIX host only. Use the pwsh tool for local Windows commands, or select a remote SSH host in a new session first.'
				}
				return undefined
			}
			if (execution.name === 'pwsh') {
				return 'pwsh runs only on the local Windows machine. For a remote POSIX host use the bash tool; for a remote Windows host use remote_powershell. The selected host owns the working directory, PATH and Python environment.'
			}
			return undefined
		}), 'dsh-plugin-ssh-workspace: shell tool host guard')
	}
}
