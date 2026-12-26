import test from 'node:test'
import assert from 'node:assert/strict'
import { classifySshFailure, decodeOutput } from '../lib/ssh-probe.js'
import { ensureSerializeCompat } from '../lib/v8-compat.js'

const failure = (stderr, extra = {}) => classifySshFailure({ stderr, stdout: '', timedOut: false, timeoutMs: 20000, exitCode: 255, ...extra })

test('SSH 错误分类：DNS', () => {
	assert.equal(failure('ssh: Could not resolve hostname build.local: No such host').code, 'dns')
})

test('SSH 错误分类：认证', () => {
	assert.equal(failure('dev@host: Permission denied (publickey,password).').code, 'auth')
})

test('SSH 错误分类：主机密钥', () => {
	assert.equal(failure('Host key verification failed.').code, 'host-key')
	assert.equal(failure('@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@').code, 'host-key')
})

test('SSH 错误分类：超时、拒绝、不可达', () => {
	assert.equal(classifySshFailure({ stderr: '', stdout: '', timedOut: true, timeoutMs: 20000, exitCode: null }).code, 'timeout')
	assert.equal(failure('connect to host 10.0.0.2 port 22: Connection refused').code, 'refused')
	assert.equal(failure('ssh: connect to host 10.0.0.2 port 22: No route to host').code, 'unreachable')
})

test('SSH 错误分类：中文系统 stderr 的 GBK 回退', () => {
	const gbk = Buffer.from([0xc3, 0xfb, 0xb3, 0xc6, 0xbd, 0xe2, 0xce, 0xf6, 0xd4, 0xdd, 0xca, 0xb1, 0xca, 0xa7, 0xb0, 0xdc])
	const text = decodeOutput(gbk)
	assert.ok(!text.includes('\uFFFD'))
	assert.equal(failure(text).code, 'dns')
})

test('V8 兼容模块在导入时不抛错，重复调用幂等', () => {
	const first = ensureSerializeCompat()
	const second = ensureSerializeCompat()
	assert.equal(typeof first.patched, 'boolean')
	assert.deepEqual(first, second)
	if (first.patched) assert.equal(first.wireFormat, 0x0f)
})
