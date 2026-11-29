window.__ModuleLoader__.load({
	id: "dsh-lifecycle-controls",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		var React = require("react");

		const API = {
			restart: "/lifecycle/restart",
			terminate: "/lifecycle/terminate"
		};

		async function post(url) {
			const r = await fetch(url, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: "{}"
			});
			const j = await r.json();
			if (!r.ok || j.ok === false) throw new Error(j.error || ("HTTP " + r.status));
			return j;
		}

		const css = `
.lifecycle-bar{position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:9999;display:flex;align-items:center;gap:8px;padding:6px 10px;background:rgba(30,30,40,.82);border:1px solid rgba(255,255,255,.12);border-radius:10px;box-shadow:0 4px 16px rgba(0,0,0,.35);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);font-size:13px;line-height:1.4}
.lifecycle-btn{border:none;border-radius:7px;padding:5px 14px;font-size:13px;line-height:1.4;cursor:pointer;color:#fff;transition:background .15s ease}
.lifecycle-btn:disabled{opacity:.55;cursor:default}
.lifecycle-blue{background:rgba(50,120,230,.85)}
.lifecycle-blue:hover:not(:disabled){background:rgba(50,120,230,1)}
.lifecycle-green{background:rgba(40,160,90,.85)}
.lifecycle-green:hover:not(:disabled){background:rgba(40,160,90,1)}
.lifecycle-red{background:rgba(220,60,60,.85)}
.lifecycle-red:hover:not(:disabled){background:rgba(220,60,60,1)}
.lifecycle-status{color:#ffd479;font-size:12px;white-space:nowrap}
`;

		function LifecycleBar() {
			var busy = React.useState(null)[0];
			var setBusy = React.useState(null)[1];
			var reconnecting = React.useState(false)[0];
			var setReconnecting = React.useState(false)[1];

			function tryReload() {
				if (typeof window !== "undefined" && window.location) window.location.reload();
			}

			// Poll the same origin until the backend is back, then reload.
			function watchForReturn(attemptsLeft) {
				if (typeof fetch !== "function" || attemptsLeft <= 0) {
					setBusy(null);
					setReconnecting(false);
					return;
				}
				fetch(window.location.href, { method: "HEAD", cache: "no-store" })
					.then(function () {
						setReconnecting(false);
						tryReload();
					})
					.catch(function () {
						setTimeout(function () { watchForReturn(attemptsLeft - 1); }, 1200);
					});
			}

			function doAction(kind) {
				if (busy) return;
				if (kind === "refresh") { tryReload(); return; }
				if (typeof window !== "undefined" && window.confirm) {
					var msg = kind === "restart" ? "确定要重启后端进程吗？" : "确定要终止后端进程吗？";
					if (!window.confirm(msg)) return;
				}
				setBusy(kind);
				post(API[kind]).then(onTriggered).catch(onTriggerFailed);

				// 重启：后端先启动新进程、再优雅退出旧进程。页面先尝试关闭自身，
				// 若浏览器拦截（脚本无法关闭非脚本打开的窗口）则通过重连轮询在后端恢复后自动刷新。
				function onTriggered() {
					if (kind === "restart") {
						beginReconnect();
						try { if (typeof window !== "undefined" && window.close) window.close(); } catch (e) {}
					} else {
						try { if (typeof window !== "undefined" && window.close) window.close(); } catch (e) {}
					}
				}
				function onTriggerFailed() {
					// 连接可能在响应到达前就中断（进程正在退出）。
					if (kind === "restart") {
						beginReconnect();
					} else {
						setBusy(null);
					}
				}
				function beginReconnect() {
					setReconnecting(true);
					setTimeout(function () { watchForReturn(60); }, 800);
				}
			}

			return React.createElement("div", { className: "lifecycle-bar" },
				React.createElement("button", {
					className: "lifecycle-btn lifecycle-blue",
					onClick: function () { doAction("restart"); },
					disabled: !!busy,
					title: "退出页面并终止后端进程，随后后台重启新进程"
				}, busy === "restart" ? "重启中..." : "重启"),
				React.createElement("button", {
					className: "lifecycle-btn lifecycle-green",
					onClick: function () { doAction("refresh"); },
					disabled: !!busy,
					title: "刷新当前页面（等同 F5）"
				}, "刷新"),
				React.createElement("button", {
					className: "lifecycle-btn lifecycle-red",
					onClick: function () { doAction("terminate"); },
					disabled: !!busy,
					title: "退出当前页面并终止后端进程"
				}, busy === "terminate" ? "终止中..." : "终止"),
				reconnecting ? React.createElement("span", { className: "lifecycle-status" }, "重新连接中...") : null
			);
		}

		function injectStyle() {
			const id = "lifecycle-style";
			if (document.getElementById(id)) return;
			const s = document.createElement("style");
			s.id = id;
			s.textContent = css;
			document.head.appendChild(s);
		}

		var inject = ["slots"];

		function apply(ctx) {
			injectStyle();
			const slots = ctx.get("slots");
			if (slots === undefined) return;
			slots.inject("shell.overlay", () => slots.register(
				{ name: "shell.overlay", id: "lifecycle-controls", order: 1000 },
				() => React.createElement(LifecycleBar, null)
			));
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
