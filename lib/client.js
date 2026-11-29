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
.lifecycle-bar{position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:9999;display:flex;align-items:center;gap:8px;padding:6px 10px;background:rgba(30,30,40,.82);border:1px solid rgba(255,255,255,.12);border-radius:10px;box-shadow:0 4px 16px rgba(0,0,0,.35);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);font-size:13px;line-height:1.4;cursor:grab;user-select:none;-webkit-user-select:none;touch-action:none}
.lifecycle-bar.lifecycle-dragging{cursor:grabbing;box-shadow:0 8px 24px rgba(0,0,0,.5)}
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

		// ---- 自由拖动：位置持久化 -------------------------------------------
		const POS_KEY = "lifecycle-bar-pos";
		const BAR_MARGIN = 4;

		/** Read the last saved bar position from localStorage (null = default top-center). */
		function loadSavedPos() {
			try {
				var raw = window.localStorage.getItem(POS_KEY);
				if (!raw) return null;
				var p = JSON.parse(raw);
				if (p && typeof p.x === "number" && isFinite(p.x) && typeof p.y === "number" && isFinite(p.y)) {
					return { x: p.x, y: p.y };
				}
			} catch (e) {}
			return null;
		}

		function savePos(p) {
			try { window.localStorage.setItem(POS_KEY, JSON.stringify(p)); } catch (e) {}
		}

		/** Clamp a top-left position so the bar (w × h) stays inside the viewport. */
		function clampPos(x, y, w, h) {
			var maxX = window.innerWidth - w - BAR_MARGIN;
			var maxY = window.innerHeight - h - BAR_MARGIN;
			return {
				x: Math.max(BAR_MARGIN, Math.min(x, maxX)),
				y: Math.max(BAR_MARGIN, Math.min(y, maxY))
			};
		}

		function LifecycleBar() {
			var busy = React.useState(null)[0];
			var setBusy = React.useState(null)[1];
			var reconnecting = React.useState(false)[0];
			var setReconnecting = React.useState(false)[1];
			// 拖动位置：null = 默认（顶端居中），{x,y} = 视口左上角像素坐标
			var posState = React.useState(loadSavedPos);
			var pos = posState[0];
			var setPos = posState[1];
			var draggingState = React.useState(false);
			var dragging = draggingState[0];
			var setDragging = draggingState[1];
			var barRef = React.useRef(null);
			var dragRef = React.useRef(null); // {dx,dy,w,h,last}

			function onPointerDown(e) {
				if (e.button !== 0) return;          // 仅左键
				if (dragRef.current) return;         // 已在拖动中
				if (e.target && e.target.closest && e.target.closest(".lifecycle-btn, .lifecycle-status")) return; // 按钮不作为拖动把手
				var el = barRef.current;
				if (!el) return;
				var rect = el.getBoundingClientRect();
				dragRef.current = { dx: e.clientX - rect.left, dy: e.clientY - rect.top, w: rect.width, h: rect.height };
				try { el.setPointerCapture(e.pointerId); } catch (err) {}
				setDragging(true);
				e.preventDefault();
			}

			function onPointerMove(e) {
				var d = dragRef.current;
				if (!d) return;
				var p = clampPos(e.clientX - d.dx, e.clientY - d.dy, d.w, d.h);
				d.last = p;
				setPos(p);
			}

			function endDrag(e) {
				var d = dragRef.current;
				if (!d) return;
				dragRef.current = null;
				setDragging(false);
				if (e && e.pointerId !== undefined && barRef.current) {
					try { barRef.current.releasePointerCapture(e.pointerId); } catch (err) {}
				}
				if (d.last) savePos(d.last); // 仅位置真的变过才写盘
			}

			// 窗口尺寸变化时把已保存的位置夹回视口内（含挂载后首帧的一次性夹紧）。
			React.useEffect(function () {
				function reclamp() {
					var el = barRef.current;
					if (!el) return;
					setPos(function (p) {
						if (!p) return p;
						var rect = el.getBoundingClientRect();
						return clampPos(p.x, p.y, rect.width, rect.height);
					});
				}
				window.addEventListener("resize", reclamp);
				reclamp();
				return function () { window.removeEventListener("resize", reclamp); };
			}, []);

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

			return React.createElement("div", {
					ref: barRef,
					className: "lifecycle-bar" + (dragging ? " lifecycle-dragging" : ""),
					style: pos ? { left: pos.x + "px", top: pos.y + "px", transform: "none" } : undefined,
					onPointerDown: onPointerDown,
					onPointerMove: onPointerMove,
					onPointerUp: endDrag,
					onPointerCancel: endDrag,
					title: "按住空白处可拖动位置"
				},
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
