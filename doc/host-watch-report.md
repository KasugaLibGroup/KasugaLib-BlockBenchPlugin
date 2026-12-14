# 热重载调试实测报告

## 需要 owner 手动安装 / 授权

清单为空。本次没有使用 sudo、GUI 授权或代理，没有需要 owner 补做的步骤。

实际执行 `npm install --prefix /Users/lingshi/tools/pw --no-audit --no-fund playwright`，输出 `added 2 packages in 12s`；安装版本为 Playwright 1.66.0。系统 Chrome 的可执行文件存在，但长驻时正常退出，最终采用实际检查存在的 Playwright 缓存 `chromium_headless_shell-1255`。曾启动下载新版 Chromium 1259，192.4 MiB 下载停在 0%，发现可用缓存后主动取消；本次成功回路没有依赖该下载，也没有要求 owner 重试。

## 回路怎么用（三条命令）

在本仓库执行；第二条使用本次实测通过的隔离浏览器路径：

```sh
npm install --prefix "$HOME/tools/pw" playwright
export NODE_PATH="$HOME/tools/pw/node_modules" CHROME_PATH="$HOME/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell"
npm run host:watch
```

一次性运行把第三条改成 `npm run host:watch -- --once`；默认系统 Chrome 可省略 `CHROME_PATH`，有窗口运行使用系统 Chrome 并设 `HEADED=1`。其他机器的 Chromium 缓存版本可能不同，应指定真实可执行路径；系统 Chrome 或外部安装的 Playwright Chromium 均可使用。

默认宿主是 `http://127.0.0.1:8794/`。没有服务时，脚本复制发现的 Blockbench 参考源码到系统临时目录，在副本执行 `npm install --no-audit --no-fund` 与 `npm run serve -- --port 8794 --host 127.0.0.1`；有服务时复用。可通过 `BLOCKBENCH_SOURCE` 指定参考目录、`BLOCKBENCH_URL` 指定现有服务；找不到参考源码时浅克隆官方源码到临时目录。

保存插件后检查 `build/reports/host-watch/state.json`、`console.log`、`screenshot.png`。编号目录保留本次运行每轮证据；另一次运行会覆盖同名编号，需保留多个会话时设置不同的 `KASUGA_HOST_OUTPUT`。Ctrl+C 会关闭浏览器、停止自启动的服务进程树并删除副本；复用的宿主不归脚本管理。

## 已知事实复核

- 工作树没有 `srcRef/Blockbench`；通过主 checkout 的 Git common directory 找到只读参考 `/Users/lingshi/coding/minecraft/Kuayue/srcRef/Blockbench`，实际版本为 **5.2.4**，不是任务背景所举的 5.2.2。
- 参考 `js/plugin_loader.ts:719-720` 的网页文件插件 `reload()` 直接返回；`isReloadable():833-835` 对文件插件要求 `isApp`。实测 `hostReloadable=false`。
- 当前插件 `onunload` 起于 `kasuga_model_components.js:3346`，实际删除 Panel、模式、actions、properties、listeners、preview 和诊断 API；重载日志确认 Panel/API 均清空。
- 原有 `test/blockbench-smoke.cjs` 使用真实 Playwright 的 `new Plugin().loadFromFile({content}, true)`，并接受 confirm；新工具沿用这个注入入口，不调用网页禁用的 reload。
- `build.js` 把 `options.port` 传给 esbuild serve；本次明确指定 8794，端口成功响应 HTTP 200。

## 实测证据

成功会话：`45d67f0c-05da-4386-a35e-ee2894ff23ff`；浏览器 PID **9789**，从 06:23:40 UTC 启动到 06:26:12 UTC 主动关闭，期间没有重启。改动只把面板标题追加 `[hot]`，然后逐字恢复；插件最终 SHA-256 与初始一致：

```text
3eabd7696bd1b886a7e1af5448685db71873345ab6e4d57c3cf34838cbe193e4
```

| 字段 | 初次注入 | 第一次重载 | 第二次重载（回滚） |
|---|---|---|---|
| 证据目录 | 000-initial | 001-reload | 002-reload |
| ok | true | true | true |
| panel.title | Kasuga 骨骼组件 | Kasuga 骨骼组件 [hot] | Kasuga 骨骼组件 |
| panel.exists / connected / visible | true / true / true | true / true / true | true / true / true |
| panel.domCount | 1 | 1 | 1 |
| projectName / projectCount | ik-six-hinge / 1 | ik-six-hinge / 1 | ik-six-hinge / 1 |
| groupCount / ikGroupCount | 9 / 8 | 9 / 8 | 9 / 8 |
| roleList | j1,j2,j3,j4,j5,j6,tip,goal | 相同 | 相同 |
| Plugins.all 长度 / 插件实例数 | 155 / 1 | 155 / 1 | 155 / 1 |
| registeredMatchesInstance | true | true | true |
| navigationCount | 1 | 1 | 1 |
| documentTimeOrigin | 1797229420669.2 | 1797229420669.2 | 1797229420669.2 |
| pageErrors / exceptions / anomalies | [] / [] / [] | [] / [] / [] | [] / [] / [] |
| consoleErrors | 宿主 SW 404 / 统计接口 CORS | [] | [] |

第一次重载前后关键日志（UTC）：

```text
06:23:42.077 [host-watch] inject title=Kasuga 骨骼组件 pluginsAll=155 panelCount=1 project=ik-six-hinge
06:24:46.193 [host-watch] unload panelGone=true apiGone=true pluginsAll=155->154
06:24:46.245 [host-watch] inject title=Kasuga 骨骼组件 [hot] pluginsAll=155 panelCount=1 project=ik-six-hinge
06:24:46.676 [cycle] END generation=1 ok=true roles=j1,j2,j3,j4,j5,j6,tip,goal navigationCount=1
```

第二次重载前后关键日志：

```text
06:24:46.245 [host-watch] inject title=Kasuga 骨骼组件 [hot] pluginsAll=155 panelCount=1 project=ik-six-hinge
06:24:47.066 [host-watch] unload panelGone=true apiGone=true pluginsAll=155->154
06:24:47.111 [host-watch] inject title=Kasuga 骨骼组件 pluginsAll=155 panelCount=1 project=ik-six-hinge
06:24:47.546 [cycle] END generation=2 ok=true roles=j1,j2,j3,j4,j5,j6,tip,goal navigationCount=1
```

两张重载截图已通过图片读取工具检查，左上角标题明确出现 / 消失 `[HOT]`：

- [第一次重载截图](../build/reports/host-watch/001-reload/screenshot.png)
- [第二次重载截图](../build/reports/host-watch/002-reload/screenshot.png)

初次截图为 `build/reports/host-watch/000-initial/screenshot.png`；两次状态和原始日志分别位于 `001-reload/state.json`、`001-reload/console.log`、`002-reload/state.json`、`002-reload/console.log`。完整自动断言保存在 `build/reports/host-watch/verification.json`，确认两次重载的 PID、页面标记、time origin、数量、role 与异常，以及回滚后额外空闲 45 秒浏览器仍存活。

`--once` 已在复用服务的条件下实测，退出状态 0；证据是 `build/reports/host-watch/once/000-initial/`。还使用默认系统 Chrome 实测了冷启动 `--once`：自动复制 / 安装 / 启动 / 注入 / 抓证据 / 退出全通过，证据是 `build/reports/host-watch/once-cold/000-initial/`，最后清理日志为 `06:28:39.563 browserClosed=true ownedHostGroupsAlive=0`。`npm test` 23 项全通过，脚本语法和 diff whitespace 检查通过。没有添加插件 dependencies/devDependencies，没有修改插件业务文件的最终内容，没有 push 或创建 PR；工作树原有的未跟踪 package-lock.json 未改动。

## 已知限制与清理

系统 Chrome 158 的两个独立空白页在同一时刻、约启动 32 秒后以 exitCode=0 正常退出，移除 `--no-startup-window` 仍复现；没有 crash/pageerror，根因尚未确定。它与 Blockbench / 插件无关，可能受外部应用退出控制；本次独立 headless shell 159 长驻超过 150 秒并完成两次重载。对照日志保存在 `build/reports/host-watch/chrome-default.log` 与 `chrome-with-startup-window.log`。

headless Metal 有 CVDisplayLink 警告，但截图中的模型、骨骼和面板正常渲染；GPU 表现仍依赖系统与 Chrome，不代表游戏运行正确。默认只等面板 350 ms，可用 `KASUGA_HOST_SETTLE_MS` 调整；文件事件合并窗口为 300 ms。重开当前模型会重置 Undo、选中状态和配置模式；工具用原生 codec 捕获当前工程，不保存私有模型、不连接游戏或自动同步目录。

首次运行有宿主 service_worker.js 404、远程统计接口 CORS console error，全部原样记录；两轮插件重载 consoleErrors/pageErrors 均为空。窗口关闭 / 浏览器退出会停止 watcher 并清理自有宿主，不会自动更换浏览器来伪造连续性。

完成前主动 SIGINT 关闭成功会话，日志为 `06:26:14.636 [cleanup] browserClosed=true ownedHostGroupsAlive=0`，后续冷启动 once 也已自动清理；所有本 worker 启动的浏览器、服务、安装进程已停止，8794 已释放，临时构建副本已删除，参考目录仍没有 node_modules，最终检查存于 `build/reports/host-watch/cleanup.json`。
