import test from 'node:test'
import assert from 'node:assert/strict'
import {
	SshInputError,
	createManualRecord,
	deriveAlias,
	parseAddress,
	parseManualInput,
	parseSshCommand,
	renderHostBlock,
	renderManagedConfig,
	tokenizeSshCommand,
} from '../lib/ssh-target.js'

test('解析常见地址写法', () => {
	assert.deepEqual(parseAddress('dev@build.example.com'), { hostName: 'build.example.com', user: 'dev' })
	assert.deepEqual(parseAddress('dev@192.168.1.20:2222'), { hostName: '192.168.1.20', user: 'dev', port: 2222 })
	assert.deepEqual(parseAddress('mac'), { hostName: 'mac' })
	assert.deepEqual(parseAddress('[::1]:2200'), { hostName: '::1', port: 2200 })
	assert.deepEqual(parseAddress('ssh://dev@build.example.com:2200/'), { hostName: 'build.example.com', user: 'dev', port: 2200 })
})

test('拒绝不合法地址、协议降级与密码', () => {
	assert.throws(() => parseAddress(''), SshInputError)
	assert.throws(() => parseAddress('dev@host:notaport'), SshInputError)
	assert.throws(() => parseAddress('host name'), SshInputError)
	assert.throws(() => parseAddress('-oProxyCommand=calc'), SshInputError)
	assert.throws(() => parseAddress('ssh://dev:pw@host'), /密码/)
	assert.throws(() => parseAddress('ssh://dev@host:70000'), SshInputError)
	assert.throws(() => parseAddress('ssh://dev@host/some/path'), SshInputError)
})

test('tokenizer 保留 Windows 路径并支持引号', () => {
	assert.deepEqual(tokenizeSshCommand('ssh -i "C:\\Users\\me\\my key" dev@host'), ['ssh', '-i', 'C:\\Users\\me\\my key', 'dev@host'])
	assert.deepEqual(tokenizeSshCommand("ssh -o 'ProxyCommand=nc %h %p' host"), ['ssh', '-o', 'ProxyCommand=nc %h %p', 'host'])
	assert.throws(() => tokenizeSshCommand('ssh "unclosed'), SshInputError)
})

test('解析 ssh 命令：端口、私钥、用户、跳板与 -o', () => {
	const parsed = parseSshCommand('ssh -p 2222 -i ~/.ssh/id_ed25519 -i ~/.ssh/id_ecdsa -l dev -J jump@bastion -o ServerAliveInterval=30 -o "StrictHostKeyChecking=accept-new" build.example.com')
	assert.deepEqual(parsed, {
		hostName: 'build.example.com',
		user: 'dev',
		port: 2222,
		identityFiles: ['~/.ssh/id_ed25519', '~/.ssh/id_ecdsa'],
		proxyJump: 'jump@bastion',
		options: [
			{ key: 'ServerAliveInterval', value: '30' },
			{ key: 'StrictHostKeyChecking', value: 'accept-new' },
		],
	})
	assert.deepEqual(parseSshCommand('ssh -p2222 dev@host'), { hostName: 'host', user: 'dev', port: 2222 })
	assert.deepEqual(parseSshCommand('ssh -oPort=2200 -l dev host'), { hostName: 'host', user: 'dev', port: 2200 })
	assert.deepEqual(parseSshCommand('ssh -o HostName=real.example.com dev@alias'), { hostName: 'real.example.com', user: 'dev' })
	assert.deepEqual(parseSshCommand('ssh -C -T host').options, [{ key: 'Compression', value: 'yes' }])
	assert.deepEqual(parseSshCommand('ssh -4 host').options, [{ key: 'AddressFamily', value: 'inet' }])
})

test('ssh 命令冲突与不支持选项会失败', () => {
	assert.throws(() => parseSshCommand('ssh -p 22 -p 23 host'), /端口被指定了两次/)
	assert.throws(() => parseSshCommand('ssh -p 22 dev@host:23'), /端口被指定了两次/)
	assert.throws(() => parseSshCommand('ssh -l root dev@host'), /用户名被指定了两次/)
	assert.throws(() => parseSshCommand('ssh -x host'), /暂不支持/)
	assert.throws(() => parseSshCommand('ssh host extra'), /只能指定一个目标/)
	assert.throws(() => parseSshCommand('ssh -p 22'), /缺少目标/)
	assert.throws(() => parseSshCommand('ssh -o NoSuchOption host'), /无法解析选项/)
})

test('parseManualInput 区分地址与命令', () => {
	assert.equal(parseManualInput('dev@host').hostName, 'host')
	assert.equal(parseManualInput('ssh -p 22 dev@host').port, 22)
	assert.equal(parseManualInput('SSH -l dev host').user, 'dev')
	assert.throws(() => parseManualInput('line1\nline2'), SshInputError)
})

test('自动别名可读、合法且避开已占用别名', () => {
	assert.equal(deriveAlias('Build.Example.com', new Set()), 'build.example.com')
	assert.equal(deriveAlias('Build.Example.com', new Set(['build.example.com'])), 'build.example.com-2')
	assert.equal(deriveAlias('Build.Example.com', new Set(['build.example.com', 'build.example.com-2'])), 'build.example.com-3')
	assert.equal(deriveAlias('主机', new Set()), 'ssh-host')
	assert.equal(deriveAlias('-weird-', new Set()), 'weird')
})

test('createManualRecord 支持自定义别名并检测冲突', () => {
	const taken = ['mac', 'ssh-mac']
	const record = createManualRecord('ssh -p 2222 -i ~/.ssh/id_ed25519 dev@host', { alias: 'build', takenAliases: taken })
	assert.equal(record.alias, 'build')
	assert.equal(record.port, 2222)
	assert.equal(record.user, 'dev')
	assert.throws(() => createManualRecord('dev@host', { alias: 'build', takenAliases: new Set([...taken, 'build']) }), err => err.code === 'alias-exists')
	assert.throws(() => createManualRecord('dev@host', { alias: 'bad alias', takenAliases: new Set() }), err => err.code === 'invalid-alias')
	assert.throws(() => createManualRecord('dev@host', { alias: 'bad*', takenAliases: new Set() }), err => err.code === 'invalid-alias')
	assert.throws(() => createManualRecord('mac', { takenAliases: new Set(['mac']) }), err => err.code === 'alias-exists')
	assert.throws(() => createManualRecord('ssh mac', { takenAliases: new Set(['mac']) }), err => err.code === 'alias-exists')
})

test('Host 块转义正确且拒绝配置注入', () => {
	const lines = renderHostBlock({ alias: 'build', hostName: 'host', user: 'dev', port: 2222, identityFiles: ['~/.ssh/my key'], proxyJump: 'jump', options: [{ key: 'ServerAliveInterval', value: '30' }] })
	assert.deepEqual(lines, [
		'Host build',
		'    HostName host',
		'    User dev',
		'    Port 2222',
		'    IdentityFile "~/.ssh/my key"',
		'    ProxyJump jump',
		'    ServerAliveInterval 30',
	])
	assert.throws(() => renderHostBlock({ alias: 'bad alias', hostName: 'host' }), SshInputError)
	assert.throws(() => renderHostBlock({ alias: 'ok', hostName: 'host', options: [{ key: 'Bad Key', value: 'x' }] }), SshInputError)
	assert.throws(() => createManualRecord('bad\nHost pwn host'), SshInputError)
})

test('托管配置把手动主机放在 Include 前并合并用户配置', () => {
	const records = [
		{ alias: 'build', hostName: '10.0.0.2', user: 'dev', port: 2222 },
		{ alias: 'gpu', hostName: 'gpu.example.com' },
	]
	const text = renderManagedConfig(records, 'C:\\Users\\me\\.ssh\\config')
	const includeAt = text.indexOf('Include C:/Users/me/.ssh/config')
	assert.ok(includeAt > 0)
	assert.ok(text.indexOf('Host build') < includeAt)
	assert.ok(text.indexOf('Host gpu') < includeAt)
	assert.ok(text.includes('    HostName 10.0.0.2'))
	assert.ok(text.includes('    Port 2222'))
	assert.ok(text.endsWith('\n'))
	assert.ok(!text.includes('\\Users'))
})

test('含空格的用户配置路径加引号', () => {
	const text = renderManagedConfig([{ alias: 'a', hostName: 'h' }], '/Users/me/My Config/ssh config')
	assert.ok(text.includes('Include "/Users/me/My Config/ssh config"'))
})
