/**
 * DSH Desktop 的宿主进程运行在 Electron 内置的 Node 上，其 V8 版本可能比远端官方 Node 新。
 * 例如 Electron 44.11.5：process.version 是 v24.22.3，但 V8 15.2 的 node:v8 序列化格式头是
 * 0x10（格式 16）；官方 Node 24.22.3 / 26.13.1 的 V8 13.6 / 14.6 是 0x0f（格式 15）。
 *
 * dsh-exec-host 的执行协议直接对每帧调用 node:v8 的 serialize/deserialize。较新的宿主能读
 * 旧格式，旧版远端却读不了新格式，于是报 “invalid or unsupported version”。本模块在宿主侧
 * 把 16 的帧头降成 15：实测宿主生成的 16 载荷在改头后可被官方 Node 24/26 反序列化（普通
 * 对象、数组、Map/Set、Date、Error、RegExp、ArrayBuffer/Uint8Array 等），远端返回的 15
 * 帧则由宿主原生读取。这样无需给任何远端主机部署垫片或包装器。
 *
 * 只在原生格式确为 16 时启用；宿主与远端本来匹配、或宿主是其他未知格式时保持原样。
 * @module dsh-plugin-ssh-workspace/v8-compat
 */
import v8 from 'node:v8'
import { syncBuiltinESMExports } from 'node:module'

/** 宿主与远端官方 Node 不匹配时识别出的本机格式版本。 */
const LOCAL_NEWER_FORMAT = 0x10
/** 官方 Node 24.22.3 / 26.13.1 能读取的旧格式版本。 */
const COMPAT_FORMAT = 0x0f
/** 在包装函数上打标记，插件热重载或重复调用时避免重复包装。 */
const PATCHED = Symbol.for('dsh-plugin-ssh-workspace.v8SerializeCompat')
/** 包装函数上记录宿主原生格式，热重载后仍能正确报告 16 → 15。 */
const ORIGINAL_FORMAT = Symbol.for('dsh-plugin-ssh-workspace.v8SerializeOriginalFormat')

/**
 * 读取当前序列化头。只编码 undefined，不触发远端连接，也不受协议数据影响。
 * @returns 版本字节；测量失败时为 undefined。
 */
function nativeFormatVersion() {
	try {
		const probe = v8.serialize(undefined)
		return probe[0] === 0xff ? probe[1] : undefined
	} catch {
		return undefined
	}
}

/**
 * 如需要，把宿主 node:v8 的 serialize 输出头从格式 16 降为 15，并同步到 ESM 命名导入。
 * 调用是幂等的；返回可展示在设置页里的状态，不包含任何用户数据。
 * @returns {{ patched: boolean, localFormat: number | undefined, wireFormat: number | undefined }}
 */
export function ensureSerializeCompat() {
	const localFormat = nativeFormatVersion()
	const original = v8.serialize
	if (original[PATCHED] === true) {
		// 包装函数产出的是 15；原生格式在首次包装时记在 Symbol 上，旧版热重载遗留的包装函数按 16 推断。
		return { patched: true, localFormat: original[ORIGINAL_FORMAT] ?? (localFormat === COMPAT_FORMAT ? LOCAL_NEWER_FORMAT : localFormat), wireFormat: COMPAT_FORMAT }
	}
	if (localFormat !== LOCAL_NEWER_FORMAT) {
		return { patched: false, localFormat, wireFormat: localFormat }
	}

	const patched = function serialize(...args) {
		const out = original.apply(this, args)
		if (out.length > 1 && out[0] === 0xff && out[1] === LOCAL_NEWER_FORMAT) {
			// encode 的返回值可能是 Node 的共享内存池片段，不原地修改，复制到独立 Buffer 再改头。
			const copy = Buffer.allocUnsafeSlow(out.length)
			out.copy(copy)
			copy[1] = COMPAT_FORMAT
			return copy
		}
		return out
	}
	Object.defineProperty(patched, PATCHED, { value: true })
	Object.defineProperty(patched, ORIGINAL_FORMAT, { value: LOCAL_NEWER_FORMAT })
	Object.defineProperty(patched, 'name', { value: 'serialize' })
	v8.serialize = patched
	// exec-host 的 ESM 代码使用 `import { serialize } from 'node:v8'`；同步后命名绑定才会指向包装函数。
	syncBuiltinESMExports()
	return { patched: true, localFormat, wireFormat: COMPAT_FORMAT }
}
