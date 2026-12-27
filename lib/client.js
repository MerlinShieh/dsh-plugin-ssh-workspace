// dsh-plugin-ssh-workspace — browser half (client plugin bundle).
//
// Loaded by dsh-client-modules and executed through the vendored cordis Loader's lazy-CJS
// module table (window.__ModuleLoader__.load). The factory body is plain CJS with require()
// resolved against the shell's platform module table — the same shape as the reference
// dsh-plugin-restart-control. No build step: this file is the distributable bundle.
//
// 这一半只做一件事：在「设置 → SSH 工作区」里管理 SSH 主机（动态发现结果、手动添加、
// 测试连接、删除手动主机），并调用宿主半区的回环 JSON API（见 lib/index.js）。
window.__ModuleLoader__.load({
	id: "dsh-plugin-ssh-workspace",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		/** 平台 seed 解析：拿不到就返回 null，绝不抛出，避免把一个空插件变成整个外壳的加载失败。 */
		const seedProbe = { lastError: null };
		const requireSeed = (name) => {
			try {
				return require(name);
			} catch (err) {
				seedProbe.lastError = err;
				return null;
			}
		};
		const jsxRuntime = requireSeed("react/jsx-runtime");
		const react = requireSeed("react");
		if (jsxRuntime === null || react === null) {
			try {
				console.warn(
					"[dsh-plugin-ssh-workspace] required host modules unavailable — plugin disabled for this session:",
					seedProbe.lastError && seedProbe.lastError.message
				);
			} catch {}
			exports.apply = () => {};
			exports.inject = [];
			return module.exports;
		}

		const jsx = jsxRuntime.jsx;
		const jsxs = jsxRuntime.jsxs;
		const { useCallback, useEffect, useState } = react;

		/** 宿主 RPC 端点：以 document.baseURI 解析成同源路径，兼容桌面与 Web 两种载体。 */
		const API_PATH = new URL("dsh-plugin-ssh-workspace/api", document.baseURI || "http://localhost/").pathname;

		/** 调一次宿主 RPC；把网络错误和 {ok:false} 统一成带 code/hint 的异常。 */
		async function call(method, extra) {
			const response = await fetch(API_PATH, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ method, ...(extra === undefined ? {} : extra) }),
			});
			let body = null;
			try {
				body = await response.json();
			} catch {
				body = null;
			}
			if (!response.ok || body === null || body.ok !== true) {
				const info = body && body.error ? body.error : {};
				const error = new Error(info.message || `HTTP ${response.status}`);
				error.code = info.code || "http-error";
				error.hint = info.hint;
				throw error;
			}
			return body.value;
		}

		function errorResult(error) {
			return {
				status: "failed",
				stage: "request",
				message: error instanceof Error ? error.message : String(error),
				hint: error && error.hint ? error.hint : undefined,
				detail: error && error.code ? `code: ${error.code}` : undefined,
			};
		}

		function formatDuration(ms) {
			if (typeof ms !== "number" || !Number.isFinite(ms)) return "";
			return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
		}

		// ── 样式：沿用参考插件的 currentColor / color-mix，跟随 DSH 深浅主题 ─────────
		const styles = {
			wrap: { display: "flex", flexDirection: "column", gap: "14px", padding: "4px 0" },
			lede: { margin: 0, opacity: 0.72, fontSize: "12.5px", lineHeight: 1.6 },
			card: {
				border: "1px solid color-mix(in srgb, currentColor 16%, transparent)",
				borderRadius: "10px",
				padding: "12px 14px",
				display: "flex",
				flexDirection: "column",
				gap: "8px",
			},
			hostCard: {
				border: "1px solid color-mix(in srgb, currentColor 14%, transparent)",
				borderRadius: "9px",
				padding: "10px 12px",
				display: "flex",
				flexDirection: "column",
				gap: "6px",
			},
			cardHead: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", flexWrap: "wrap" },
			hostHead: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" },
			title: { margin: 0, fontSize: "13.5px", fontWeight: 600 },
			hostAlias: { margin: 0, fontSize: "13px", fontWeight: 600, fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" },
			desc: { margin: 0, fontSize: "12px", opacity: 0.68, lineHeight: 1.55 },
			meta: { margin: 0, fontSize: "11px", fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", opacity: 0.58, wordBreak: "break-all" },
			badge: {
				fontSize: "10.5px",
				padding: "1px 7px",
				borderRadius: "999px",
				border: "1px solid color-mix(in srgb, currentColor 20%, transparent)",
				background: "color-mix(in srgb, currentColor 7%, transparent)",
				opacity: 0.82,
				whiteSpace: "nowrap",
			},
			badgeWarn: {
				fontSize: "10.5px",
				padding: "1px 7px",
				borderRadius: "999px",
				background: "color-mix(in srgb, #f5a524 18%, transparent)",
				opacity: 0.95,
				whiteSpace: "nowrap",
			},
			row: { display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" },
			button: {
				appearance: "none",
				border: "1px solid color-mix(in srgb, currentColor 22%, transparent)",
				borderRadius: "8px",
				padding: "5px 11px",
				fontSize: "12px",
				fontWeight: 500,
				background: "color-mix(in srgb, currentColor 7%, transparent)",
				color: "inherit",
				cursor: "pointer",
			},
			danger: {
				border: "1px solid color-mix(in srgb, #e5484d 55%, transparent)",
				background: "color-mix(in srgb, #e5484d 14%, transparent)",
				color: "inherit",
			},
			primary: { background: "color-mix(in srgb, currentColor 14%, transparent)", fontWeight: 600 },
			buttonDisabled: { opacity: 0.5, cursor: "not-allowed" },
			notice: { fontSize: "12px", lineHeight: 1.55, margin: 0, padding: "8px 10px", borderRadius: "8px", background: "color-mix(in srgb, currentColor 8%, transparent)" },
			error: { fontSize: "12px", lineHeight: 1.55, margin: 0, padding: "8px 10px", borderRadius: "8px", background: "color-mix(in srgb, #e5484d 16%, transparent)" },
			ok: { fontSize: "12px", lineHeight: 1.55, margin: 0, padding: "8px 10px", borderRadius: "8px", background: "color-mix(in srgb, #30a46c 16%, transparent)" },
			warn: { fontSize: "12px", lineHeight: 1.55, margin: 0, padding: "8px 10px", borderRadius: "8px", background: "color-mix(in srgb, #f5a524 16%, transparent)" },
			resultLine: { margin: 0 },
			hint: { margin: "4px 0 0", opacity: 0.85 },
			input: {
				flex: "1 1 320px",
				minWidth: "220px",
				padding: "7px 9px",
				borderRadius: "8px",
				border: "1px solid color-mix(in srgb, currentColor 24%, transparent)",
				background: "color-mix(in srgb, currentColor 4%, transparent)",
				color: "inherit",
				fontSize: "12.5px",
				fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
				outline: "none",
				boxSizing: "border-box",
			},
			inputSmall: {
				flex: "0 1 190px",
				minWidth: "130px",
				padding: "7px 9px",
				borderRadius: "8px",
				border: "1px solid color-mix(in srgb, currentColor 24%, transparent)",
				background: "color-mix(in srgb, currentColor 4%, transparent)",
				color: "inherit",
				fontSize: "12.5px",
				outline: "none",
				boxSizing: "border-box",
			},
			detail: {
				margin: "6px 0 0",
				padding: "6px 8px",
				borderRadius: "6px",
				background: "color-mix(in srgb, currentColor 6%, transparent)",
				fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
				fontSize: "11px",
				lineHeight: 1.5,
				whiteSpace: "pre-wrap",
				wordBreak: "break-word",
				maxHeight: "130px",
				overflow: "auto",
			},
		};

		/** 生成一个按钮，带极轻的悬停反馈（内联样式写不了 :hover）。 */
		function makeButton(label, onClick, options) {
			const opts = options === undefined ? {} : options;
			const disabled = opts.disabled === true;
			const base = { ...styles.button };
			if (opts.danger === true) Object.assign(base, styles.danger);
			else if (opts.primary === true) Object.assign(base, styles.primary);
			if (disabled) Object.assign(base, styles.buttonDisabled);
			return jsx("button", {
				type: "button",
				style: base,
				disabled,
				onClick,
				onMouseEnter: (event) => {
					if (!disabled) event.currentTarget.style.filter = "brightness(1.1)";
				},
				onMouseLeave: (event) => {
					event.currentTarget.style.filter = "";
				},
				children: label,
			});
		}

		function stageLabel(stage) {
			switch (stage) {
				case "input": return "输入校验";
				case "ssh": return "SSH 连接";
				case "dsh": return "DSH 执行主机校验";
				case "registration": return "主机注册";
				case "request": return "请求";
				default: return "检测";
			}
		}

		/** 渲染一条测试结果：成功时给出平台/目录/耗时与沙箱提示，失败时给出阶段、原因与建议。 */
		function TestResult(props) {
			const result = props.result;
			if (result === null || result === undefined) return null;
			if (result.loading === true) {
				return jsx("p", { style: styles.notice, children: "正在检测连接…（首次连接会准备远端 Node 与执行守护进程，可能需要几十秒）" });
			}
			if (result.status === "ok") {
				const ssh = result.ssh || {};
				const lines = [];
				if (result.stage === "ssh") {
					lines.push(`SSH 连接成功 · ${ssh.platformRaw || ssh.platform} ${ssh.arch || ""} · 主目录 ${ssh.home} · 耗时 ${formatDuration(result.latencyMs)}`);
					if (result.candidate && result.candidate.alias) lines.push(`保存后别名：${result.candidate.alias}。保存后还会校验 DSH 执行守护进程。`);
				} else {
					const dsh = result.dsh || {};
					lines.push(`已连接并通过 DSH 校验 · ${dsh.platform || ssh.platform} ${ssh.arch || ""} · 主目录 ${dsh.home || ssh.home}`);
					lines.push(`SSH ${formatDuration(result.sshLatencyMs)} + 执行守护进程 ${formatDuration(result.dshLatencyMs)}`);
					if (dsh.sandbox && Array.isArray(dsh.sandbox.runners) && dsh.sandbox.runners.length === 0) {
						lines.push("远端未提供沙箱运行器：全新会话在“工作区内修改 / 仅可查看”模式下执行远端命令会失败；文件工具仍受守护进程路径约束。需要远端命令时可使用完全权限。");
					}
				}
				return jsx("div", { style: styles.ok, children: lines.map((line, i) => jsx("p", { style: styles.resultLine, children: line }, i)) });
			}
			const children = [jsx("p", { style: styles.resultLine, children: `✗ ${stageLabel(result.stage)}未通过：${result.message}` }, "msg")];
			if (result.hint) children.push(jsx("p", { style: styles.hint, children: result.hint }, "hint"));
			if (result.detail) children.push(jsx("pre", { style: styles.detail, children: result.detail }, "detail"));
			return jsx("div", { style: styles.error, children });
		}

		function sourceBadge(host) {
			return host.source === "manual" ? "手动添加" : "来自 ~/.ssh/config";
		}

		function HostCard(props) {
			const host = props.host;
			const result = props.result;
			const testBusy = result && result.loading === true;
			const detailText = host.source === "manual" && host.detail
				? `${host.detail.authority}${host.detail.identityFiles && host.detail.identityFiles.length > 0 ? ` · 私钥 ${host.detail.identityFiles.join(", ")}` : ""}${host.detail.proxyJump ? ` · 跳板 ${host.detail.proxyJump}` : ""}`
				: `handle: ${host.handle} · 由 OpenSSH 配置动态发现`;
			return jsxs("div", {
				style: styles.hostCard,
				children: [
					jsxs("div", {
						style: styles.cardHead,
						children: [
							jsxs("div", {
								style: styles.hostHead,
								children: [
									jsx("h5", { style: styles.hostAlias, children: host.alias }),
									jsx("span", { style: styles.badge, children: sourceBadge(host) }),
									host.registered === false ? jsx("span", { style: styles.badgeWarn, children: "等待注册" }) : null,
								].filter(Boolean),
							}),
							jsxs("div", {
								style: styles.row,
								children: [
									makeButton(testBusy ? "检测中…" : "检测连接", () => props.onTest(host), { disabled: props.anyBusy || testBusy, primary: true }),
									host.source === "manual"
										? makeButton("删除", () => props.onRemove(host.alias), { disabled: props.anyBusy || testBusy, danger: true })
										: null,
								].filter(Boolean),
							}),
						],
					}),
					jsx("p", { style: styles.meta, children: detailText }),
					jsx(TestResult, { result }),
				],
			});
		}

		/** 设置分区主体。 */
		function SshWorkspaceSection() {
			const [snapshot, setSnapshot] = useState(null);
			const [loadError, setLoadError] = useState(null);
			const [notice, setNotice] = useState(null);
			const [busy, setBusy] = useState(null);
			const [results, setResults] = useState({});
			const [draft, setDraft] = useState("");
			const [aliasInput, setAliasInput] = useState("");
			const [draftResult, setDraftResult] = useState(null);

			const refresh = useCallback(async (silent) => {
				try {
					const value = await call("state");
					setSnapshot(value);
					setLoadError(null);
				} catch (err) {
					if (silent !== true) setLoadError(err instanceof Error ? err.message : String(err));
				}
			}, []);

			useEffect(() => {
				void refresh(false);
				const timer = setInterval(() => {
					if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
					void refresh(true);
				}, 4000);
				return () => clearInterval(timer);
			}, [refresh]);

			const runHostTest = useCallback(async (handle) => {
				setResults((prev) => ({ ...prev, [handle]: { loading: true } }));
				let value;
				try {
					value = await call("test", { mode: "host", handle });
				} catch (err) {
					value = errorResult(err);
				}
				setResults((prev) => ({ ...prev, [handle]: value }));
			}, []);

			const onDraftTest = useCallback(async () => {
				if (draft.trim() === "") {
					setDraftResult({ status: "failed", stage: "input", message: "请先输入 SSH 地址或命令。" });
					return;
				}
				setBusy("draft-test");
				setDraftResult({ loading: true });
				try {
					const value = await call("test", { mode: "draft", input: draft, ...(aliasInput.trim() === "" ? {} : { alias: aliasInput.trim() }) });
					setDraftResult(value);
				} catch (err) {
					setDraftResult(errorResult(err));
				} finally {
					setBusy(null);
				}
			}, [draft, aliasInput]);

			const onAdd = useCallback(async () => {
				if (draft.trim() === "") {
					setDraftResult({ status: "failed", stage: "input", message: "请先输入 SSH 地址或命令。" });
					return;
				}
				setBusy("add");
				setNotice(null);
				setDraftResult(null);
				try {
					const value = await call("add", { input: draft, ...(aliasInput.trim() === "" ? {} : { alias: aliasInput.trim() }) });
					if (value.status === "ok") {
						setSnapshot(value.snapshot);
						setDraft("");
						setAliasInput("");
						if (value.registered === true) {
							setNotice(`已保存并注册手动主机 ${value.aliases.alias}。正在自动执行 DSH 执行守护进程校验；首次可能需要几十秒。`);
							void runHostTest(value.aliases.handle);
						} else {
							setNotice(`已保存手动主机 ${value.aliases.alias}，但它尚未出现在执行主机列表。请稍等刷新；若持续如此，请检查 ~/.dsh/dsh-plugin-ssh-workspace/ssh_config 的语法。`);
						}
					} else {
						setDraftResult(value);
					}
				} catch (err) {
					setDraftResult(errorResult(err));
				} finally {
					setBusy(null);
				}
			}, [draft, aliasInput, runHostTest]);

			const onRemove = useCallback(async (alias) => {
				setBusy(`remove:${alias}`);
				setNotice(null);
				try {
					const value = await call("remove", { alias });
					setSnapshot(value.snapshot);
					setResults((prev) => {
						const next = { ...prev };
						delete next[`ssh-${alias}`];
						return next;
					});
					setNotice(`已删除手动主机 ${alias}。您自己的 ~/.ssh/config 未被修改。`);
				} catch (err) {
					setLoadError(err instanceof Error ? err.message : String(err));
				} finally {
					setBusy(null);
				}
			}, []);

			const anyBusy = busy !== null;
			const hosts = snapshot ? snapshot.hosts : [];
			const compat = snapshot ? snapshot.compat : null;
			const children = [];

			children.push(jsx("p", {
				style: styles.lede,
				children: "这里的 SSH 主机用于创建远程工作区（DSH 0.4 起）：在侧边栏「工作区」分区点击「添加其他机器上的文件夹」（「添加工作区」之后的按钮），选择主机与远端目录；随后在该工作区新建会话，工具调用就会在远端目录运行。主机列表会自动跟随 ~/.ssh/config 的变化；手动添加的主机写入 DSH 目录下的托管配置，系统通过 Include 合并您原来的 SSH 配置，不会改动原文件。",
			}));

			if (loadError !== null) children.push(jsx("p", { style: styles.error, children: `读取状态失败：${loadError}` }));
			if (notice !== null) children.push(jsx("p", { style: styles.notice, children: notice }));
			if (snapshot && snapshot.problem) children.push(jsx("p", { style: styles.warn, children: snapshot.problem }));

			if (snapshot !== null) {
				children.push(jsx("p", {
					style: styles.meta,
					children: `SSH 配置：${snapshot.sshConfig.path}${snapshot.sshConfig.exists ? "" : "（不存在）"} · V8 帧兼容：${compat && compat.patched ? `已启用（格式 ${compat.localFormat} → ${compat.wireFormat}）` : "无需处理"}`,
				}));
			}

			// 主机列表
			const hostCards = hosts.map((host) => jsx(HostCard, {
				host,
				result: results[host.handle],
				anyBusy,
				onTest: (target) => { void runHostTest(target.handle); },
				onRemove,
			}, host.handle));

			children.push(
				jsxs("div", {
					style: styles.card,
					children: [
						jsxs("div", {
							style: styles.cardHead,
							children: [
								jsx("h4", { style: styles.title, children: `可用主机（${hosts.length}）` }),
								makeButton("刷新列表", () => { setNotice(null); void refresh(false); }, { disabled: anyBusy }),
							],
						}),
						hosts.length === 0
							? jsx("p", { style: styles.desc, children: "还没有发现可用主机。请确认 ~/.ssh/config 中至少有一个具体的 Host 别名（不含通配符），或在下方手动添加。" })
							: jsxs("div", { style: { display: "flex", flexDirection: "column", gap: "8px" }, children: hostCards }),
					],
				})
			);

			// 手动添加
			children.push(
				jsxs("div", {
					style: styles.card,
					children: [
						jsx("h4", { style: styles.title, children: "手动添加 SSH 主机" }),
						jsx("p", {
							style: styles.desc,
							children: "输入地址（user@host、user@host:端口、ssh://user@host:端口），或输入 ssh 命令（支持 -p、-i、-l、-J、-o）。其他选项请写进 ~/.ssh/config 的 Host 块后直接输入该别名。可先“检测连接”再保存。",
						}),
						jsxs("div", {
							style: styles.row,
							children: [
								jsx("input", {
									type: "text",
									style: styles.input,
									value: draft,
									placeholder: "user@host:端口  或  ssh -p 2222 -i ~/.ssh/id_ed25519 dev@192.168.1.20",
									disabled: anyBusy,
									spellCheck: false,
									autoComplete: "off",
									onChange: (event) => { setDraft(event.target.value); },
									onKeyDown: (event) => { if (event.key === "Enter" && !anyBusy) void onDraftTest(); },
								}),
								jsx("input", {
									type: "text",
									style: styles.inputSmall,
									value: aliasInput,
									placeholder: "别名（可选）",
									disabled: anyBusy,
									spellCheck: false,
									autoComplete: "off",
									onChange: (event) => { setAliasInput(event.target.value); },
								}),
							],
						}),
						jsxs("div", {
							style: styles.row,
							children: [
								makeButton(busy === "draft-test" ? "检测中…" : "检测连接", () => { void onDraftTest(); }, { disabled: anyBusy, primary: false }),
								makeButton(busy === "add" ? "保存中…" : "保存并启用", () => { void onAdd(); }, { disabled: anyBusy, primary: true }),
							],
						}),
						jsx(TestResult, { result: draftResult }),
						jsx("p", {
							style: styles.desc,
							children: "保存前会用真实 ssh 做非交互探测（BatchMode，不支持密码输入）；首次连接要求主机密钥已在 known_hosts 中，可先在本机终端运行一次 ssh 核对并信任指纹。保存后会自动校验 DSH 执行守护进程。",
						}),
					],
				})
			);

			children.push(jsx("p", {
				style: styles.desc,
				children: "提示：SSH 探测与本机校验不等于 DSH 新会话的全部体验——文件树、终端与 diff 面板仍显示本机内容；每个会话只使用一台执行主机；远端在受限权限下执行命令需要可用的沙箱运行器。",
			}));

			return jsx("div", { style: styles.wrap, children });
		}

		const inject = ["slots", "locale"];

		/**
		 * 客户端插件主体：把「SSH 工作区 / SSH workspaces」注册为设置里的一个分区。
		 * @param ctx 客户端 cordis 上下文。
		 */
		function apply(ctx) {
			ctx.slots.inject("settings.section", () =>
				ctx.slots.register(
					{
						id: "ssh-workspace",
						order: 65,
						label: "SSH 工作区 / SSH workspaces",
						name: "settings.section",
					},
					SshWorkspaceSection
				)
			);
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	},
});
