# dsh-lifecycle-controls

DSH 永久插件：提供三个悬浮按钮（默认位于页面顶端中间），用于控制后端进程生命周期。**按钮栏可自由拖动到页面任意位置**，位置自动记忆（localStorage），刷新 / 重启后保持。

## 按钮说明

三个按钮颜色分别为蓝、绿、红，整条按钮栏可拖动：

![按钮示意图](assets/buttons-screenshot.png)

- **重启**（蓝）— 点击后弹确认框；后端通过 **`systemd-run --user` 启动一个瞬态系统单元**（`dsh-lifecycle-restart-<时间戳>.service`，独立 cgroup，不受 dsh 退出时的 scope 清理影响）作为接班 watcher：等旧进程退出（优雅退出挂起时 60 秒后 `SIGKILL` 兜底）→ 等端口 3080 释放 → 在同一地址 `127.0.0.1:3080` 拉起新的 `dsh web`。HTTP 路由**先验证 watcher 单元确实 active，才对自己 `SIGTERM`**——单元启动失败时保持 dsh 运行并返回错误，绝不让后端死得没人接。前端页面先尝试关闭自身（`window.close()`），若被浏览器拦截则自动轮询探测，服务恢复后自动刷新页面重连。日志写入 `/tmp/dsh-restart.log`，亦可用 `journalctl --user -u 'dsh-lifecycle-restart-*'` 查看。
- **刷新**（绿）— `window.location.reload()`，等同 F5。
- **终止**（红）— 点击后弹确认框；先尝试 `window.close()` 关闭页面（浏览器可能拦截），随后 `SIGTERM` 优雅终止后端进程。

每个「重启 / 终止」前都会弹确认框防止误触。

## 拖动说明

- 按住按钮栏的**空白处**（按钮之间的缝隙或内边距）即可拖动，按钮本身不触发拖动。
- 位置被夹紧在视口范围内，不会拖出屏幕；窗口缩小后自动夹回可视区。
- 拖动结束后的位置写入 `localStorage`（键名 `lifecycle-bar-pos`），刷新、重启后保持；清除该键即可恢复默认顶端居中。

## 结构

- `package.json` — 插件清单：`dsh.bundle.patch` 声明宿主插件行，`dsh.client` 声明 web 端客户端包。
- `cordis.patch.yml` — 向 Cordis 组合树插入宿主插件行（`lifecycle-controls`）。
- `lib/index.js` — Host 端：注册 `POST /lifecycle/restart` 与 `POST /lifecycle/terminate` 两条 loopback HTTP 路由；启动后自检 `/mnt/*` 9p 挂载健康状态。
- `lib/client.js` — Client 端：注入 CSS 样式，并通过 `shell.overlay` 槽位渲染可拖动按钮栏，调用上述路由。

## 安装

插件以本地链接形式接入某个 DSH profile（例如 `~/.dsh/profiles/web`）：

```bash
cd ~/.dsh/profiles/web
# 在 package.json 的 dsh.profile.bundles 中加入 "dsh-lifecycle-controls"
# 在 dependencies 中加入 "dsh-lifecycle-controls": "link:/path/to/lifecycle-controls"
pnpm install
```

随后重启 `dsh web` 即可自动加载（按钮在每次启动后自动出现）。

## 说明

- 重启依赖 systemd 用户实例（`systemd-run --user`）与当前进程的 PID（通过 `$PPID` 取得，即 shell 的父进程 = DSH 进程）。
- **为什么不用 `setsid` 后台分离**：dsh 的 shell 服务把每条命令放进 `dsh-subprocess-*.scope` cgroup，dsh 退出时按 cgroup 清理仍存活的进程——`setsid` 只能逃离进程组信号，逃不离 cgroup 清理，watcher 必死（曾导致「点了重启后端死了没人拉起」）。
- **9p 通道自检**：WSL 与 Windows 之间所有 `/mnt/*` 盘共享同一条 9p 连接（`trans=fd`）；杀掉有在途 9p 请求的进程可能令该连接永久 EIO（参见 microsoft/WSL#41702、#41191）。插件启动 8 秒后自动探测各 drvfs 挂载，若发现挂载死亡会在日志中给出**免重启修复命令**（`sudo umount -l <挂载点> && sudo mount -t drvfs <盘>: <挂载点>`），无需 `wsl --shutdown`。
- 若重启后希望新进程受守护 / 自动拉起，建议用 systemd 等托管 `dsh web`。

## 许可

本项目采用 [MITNC-1.1](LICENSE) 许可。
