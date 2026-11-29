# dsh-lifecycle-controls

DSH 永久插件：提供三个悬浮按钮（默认位于页面顶端中间），用于控制后端进程生命周期。**按钮栏可自由拖动到页面任意位置**，位置自动记忆（localStorage），刷新 / 重启后保持。

## 按钮说明

三个按钮颜色分别为蓝、绿、红，整条按钮栏可拖动：

![按钮示意图](assets/buttons-screenshot.png)

- **重启**（蓝）— 点击后弹确认框；后端以 `setsid` 启动一个**后台分离**的新 `dsh web` 进程（等旧进程退出、端口释放后，在同一地址 `127.0.0.1:3080` 重新提供服务），随后 `SIGTERM` 优雅退出当前进程；前端页面先尝试关闭自身（`window.close()`），若被浏览器拦截则自动轮询探测，服务恢复后自动刷新页面重连。新进程日志写入 `/tmp/dsh-restart.log`。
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
- `lib/index.js` — Host 端：注册 `POST /lifecycle/restart` 与 `POST /lifecycle/terminate` 两条 loopback HTTP 路由。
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

- 重启依赖本机 shell（`setsid` 后台分离）与当前进程的 PID（通过 `$PPID` 取得，即 shell 的父进程 = DSH 进程）。
- 若重启后希望新进程受守护 / 自动拉起，建议用 systemd 等托管 `dsh web`。
