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
/** The port `dsh web` serves; the watcher waits for it to be released. */
const PORT = 3080;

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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Restart the backend.
 *
 * The successor must survive this process's teardown, so it runs as a
 * transient systemd **user** unit: dsh runs every shell command inside a
 * `dsh-subprocess-*.scope` cgroup and kills still-running members when the
 * composition tears down — a plain `setsid` child dies with it (cgroup kill,
 * which setsid cannot escape). A user-unit watcher lives in its own cgroup
 * (user@1000.service/app.slice) and is untouched by that teardown.
 *
 * Ordering matters: the watcher is started and VERIFIED (systemctl --user
 * is-active) *before* this process is SIGTERMed. If the unit never comes up,
 * dsh is left running and an error is returned — the old code killed dsh with
 * the watcher already doomed, leaving nothing to restart it.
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

		// Watcher script (no single quotes — it is embedded in a single-quoted
		// bash -c argument): wait for this process to exit (SIGKILL fallback at
		// 60 s in case graceful shutdown hangs), wait for the port to be
		// released, then exec a fresh dsh web with output appended to LOG.
		const script = [
			"for i in $(seq 1 200); do [ -d /proc/" + pid + " ] || break; sleep 0.3; done",
			"if [ -d /proc/" + pid + " ]; then kill -KILL " + pid + " 2>/dev/null; for j in $(seq 1 20); do [ -d /proc/" + pid + " ] || break; sleep 0.3; done; fi",
			"for k in $(seq 1 50); do ss -ltn 2>/dev/null | grep -q \":" + PORT + " \" || break; sleep 0.2; done",
			"echo \"[lifecycle-controls] $(date +%F_%T) old dsh (pid " + pid + ") exited; launching new dsh web\"",
			"cd " + WORKDIR + " && exec " + NODE + " " + DSH + " web"
		].join("; ");

		// Unique unit name: a previous restart unit holds the (exec'd) current
		// dsh and completes when it exits; --collect garbage-collects it then.
		const unit = "dsh-lifecycle-restart-" + Math.floor(Date.now() / 1000);
		const run =
			"XDG_RUNTIME_DIR=\"${XDG_RUNTIME_DIR:-/run/user/$(id -u)}\" systemd-run --user --collect" +
			" --unit=" + unit +
			" -p StandardOutput=append:" + LOG +
			" -p StandardError=append:" + LOG +
			" -p Description=dsh-restart-watcher" +
			" --setenv=HOME=" + WORKDIR +
			" --setenv=PATH=\"$PATH\"" +
			" bash -c '" + script + "'";
		await runCommand(shell, run);
		console.log("[lifecycle-controls] restart: created watcher unit", unit, "for pid", pid);

		// Verify the successor is actually running before killing anything.
		let alive = false;
		let lastState = "";
		for (let i = 0; i < 10; i++) {
			await sleep(300);
			const stateRes = await runCommand(shell, "systemctl --user is-active " + unit + " 2>/dev/null");
			lastState = String(stateRes && stateRes.stdout ? String(stateRes.stdout.text || "") : "").trim();
			if (lastState === "active") { alive = true; break; }
			if (lastState === "failed" || lastState === "inactive" || lastState === "not-found") break;
		}
		if (!alive) {
			// Fail safe: leave dsh running rather than killing it with no successor.
			console.error("[lifecycle-controls] restart: watcher unit not active (state=" + lastState + "); dsh NOT killed");
			return { ok: false, error: "watcher unit " + unit + " failed to start (state=" + lastState + "); dsh left running — see " + LOG };
		}

		// Signal self to exit gracefully. Fire-and-forget so the HTTP response flushes first.
		runCommand(shell, "kill -TERM " + pid).catch(() => {});
		return { ok: true, action: "restart", pid: pid, unit: unit, log: LOG };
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

/**
 * Probe every mounted drvfs (9p) drive. Killing processes with in-flight 9p
 * requests can permanently break the shared 9p connection (all /mnt/* drives
 * ride one `trans=fd` channel); the mount then fails with EIO until it is
 * remounted. Log a loud warning with the no-reboot repair command so a dead
 * channel is diagnosed instantly instead of manifesting as mystery hangs.
 */
async function checkDrvfsHealth(ctx) {
	const shell = getShell(ctx);
	if (shell === undefined) return;
	const res = await runCommand(shell,
		"mount | awk '/type 9p/ {print $3}' | while read -r m; do if timeout 3 stat -f \"$m\" >/dev/null 2>&1; then echo \"OK $m\"; else echo \"DEAD $m\"; fi; done");
	const text = res && res.stdout ? String(res.stdout.text || "") : "";
	for (const line of text.split("\n")) {
		if (!line.startsWith("DEAD ")) continue;
		const mountPath = line.slice(5).trim();
		if (!mountPath) continue;
		const drive = (mountPath.split("/")[2] || "").toUpperCase() + ":";
		console.warn("[lifecycle-controls] 9p mount is DEAD: " + mountPath +
			" — repair (no wsl --shutdown needed): sudo umount -l " + mountPath +
			" && sudo mount -t drvfs " + drive + " " + mountPath);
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

	// One-shot 9p health probe shortly after boot (also right after a restart).
	const healthTimer = setTimeout(() => {
		checkDrvfsHealth(ctx).catch(() => {});
	}, 8000);

	return () => {
		clearTimeout(healthTimer);
		for (const d of dispose) if (d) d();
	};
}

export { name, apply, inject };
export default { name, apply, inject };
