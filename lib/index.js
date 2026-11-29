/**
 * dsh-lifecycle-controls — host half.
 *
 * Registers two loopback HTTP routes that the browser panel calls:
 *   POST /lifecycle/restart   — spawn a detached watcher that waits for this
 *                               process to exit, then launches a fresh `dsh web`
 *                               on the freed port; then SIGTERM this process.
 *   POST /lifecycle/terminate — SIGTERM this process (graceful shutdown).
 *
 * The client half mounts the top-of-page buttons and calls these routes.
 * @module dsh-lifecycle-controls
 */

/** Plugin identity; the loader row `name` must match this. */
const name = "lifecycle-controls";

/** Hard dependency: the web server (to serve the browser panel's HTTP routes).
 * `shell` is read lazily via ctx.get so restart/terminate can run. */
const inject = ["webServer"];

/** Paths to the node binary and dsh launcher of this deployment. */
const NODE = "/home/boy/.nvm/versions/node/v24.19.0/bin/node";
const DSH = "/home/boy/.nvm/versions/node/v24.19.0/bin/dsh";
const WORKDIR = "/home/boy";
const LOG = "/tmp/dsh-restart.log";

/** Read the shell service from the context (may be absent). */
function getShell(ctx) {
	return ctx.get("shell");
}

/** Run one command to completion (dsh ≥0.2: resolve() → execute()).
 * Resolves with the foreground result even on a non-zero exit; rejects only on
 * infrastructure failure. */
async function runCommand(shell, command) {
	const spec = shell.resolve({ command });
	return shell.execute(spec).then((execution) => execution.result());
}

/**
 * Restart the backend: spawn a detached `setsid` watcher that waits for the
 * current process (the shell's parent) to fully exit, then launches a fresh
 * `dsh web` on the now-free port; then SIGTERM the current process.
 * Returns a result object; the process begins shutting down after this.
 */
async function doRestart(ctx) {
	const shell = getShell(ctx);
	if (shell === undefined) return { ok: false, error: "shell unavailable" };
	try {
		// The DSH process is the parent of any shell this service spawns.
		const pidRes = await runCommand(shell, "echo $PPID");
		const text = pidRes && pidRes.stdout ? String(pidRes.stdout.text || "") : "";
		const pid = parseInt(text.trim(), 10);
		if (!pid || Number.isNaN(pid)) return { ok: false, error: "cannot resolve pid: " + text };

		// Detached watcher: wait for /proc/<pid> to disappear, then exec a fresh dsh web.
		const watcher = "setsid bash -c 'while [ -d /proc/" + pid + " ]; do sleep 0.3; done; cd " + WORKDIR + "; exec " + NODE + " " + DSH + " web' </dev/null >" + LOG + " 2>&1 &";
		// Background launch: execute() keeps the process handle after the command returns.
		shell.execute(shell.resolve({ command: watcher })).catch(() => {});
		console.log("[lifecycle-controls] restart: spawned watcher for pid", pid);

		// Signal self to exit gracefully. Fire-and-forget so the HTTP response flushes first.
		runCommand(shell, "kill -TERM " + pid).catch(() => {});
		return { ok: true, action: "restart", pid: pid };
	} catch (err) {
		console.error("[lifecycle-controls] restart error", err);
		return { ok: false, error: String((err && err.message) || err) };
	}
}

/** Terminate the backend: SIGTERM the current process (graceful shutdown). */
async function doTerminate(ctx) {
	const shell = getShell(ctx);
	if (shell === undefined) return { ok: false, error: "shell unavailable" };
	try {
		runCommand(shell, "kill -TERM $PPID").catch(() => {});
		console.log("[lifecycle-controls] terminate requested");
		return { ok: true, action: "terminate" };
	} catch (err) {
		console.error("[lifecycle-controls] terminate error", err);
		return { ok: false, error: String((err && err.message) || err) };
	}
}

function apply(ctx) {
	const webServer = ctx.get("webServer");
	if (webServer === undefined) return;

	const sendJson = (res, code, obj) => {
		res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
		res.end(JSON.stringify(obj));
	};
	const readBody = (req) => new Promise((resolve) => {
		const chunks = [];
		req.on("data", (c) => chunks.push(c));
		req.on("end", () => {
			try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); }
			catch (e) { resolve({}); }
		});
	});
	const route = (path, handler) => {
		return webServer.register({
			kind: "exact",
			path,
			handler: async (req, res) => {
				if (req.method !== "POST") {
					res.writeHead(405, { "content-type": "text/plain; charset=utf-8" });
					res.end("method not allowed");
					return;
				}
				try {
					await readBody(req);
					sendJson(res, 200, await handler());
				} catch (error) {
					sendJson(res, 500, { ok: false, error: String((error && error.message) || error) });
				}
			}
		});
	};

	const dispose = [];
	dispose.push(route("/lifecycle/restart", () => doRestart(ctx)));
	dispose.push(route("/lifecycle/terminate", () => doTerminate(ctx)));

	return () => {
		for (const d of dispose) if (d) d();
	};
}

export { name, apply, inject };
export default { name, apply, inject };
