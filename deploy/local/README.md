# 家里笔记本上的生产部署

目标是让同一台笔记本上的 Node 常驻进程同源托管前端 `dist/` 和 `/api`，再通过加密隧道供手机在外网访问。Node 只读取本机 `.env`；真实密钥不要写进前端、仓库或聊天记录。

## 1. 电源与休眠

- 长期接电源，使用原装或功率足够的电源适配器，并关闭会自动关机、休眠的节电计划。
- Windows：在“控制面板 → 电源选项 → 选择关闭笔记本计算机盖的功能”中，把“接通电源”时的合盖动作设为“不采取任何操作”；在“更改高级电源设置”中把接通电源后的睡眠设为“从不”。确认网卡不会被系统为节电而关闭。
- macOS：在“系统设置 → 电池/锁定屏幕”中关闭接通电源时的自动睡眠；也可用 `sudo pmset -a sleep 0`。无头合盖运行受机型和散热条件限制，首次部署后必须实测合盖状态，不要假定所有 Mac 都支持。
- Linux：在 `/etc/systemd/logind.conf` 中把接通电源时的 `HandleLidSwitch` 和 `HandleLidSwitchExternalPower` 设为 `ignore`，再按发行版方式重启 `systemd-logind`；重启该服务可能注销当前图形会话，应在维护窗口操作。
- 不要堵住散热孔。合盖、断电恢复、路由器重启和系统更新后，都要重新做外网验收。

## 2. 安装、构建与启动

安装仓库锁定版本的依赖，在仓库根目录执行：

```bash
npm ci
cp .env.example .env
# 在 .env 中填写本机配置；不要把该文件提交到 Git。
npm run build
npm start
```

`npm start` 等价于 `node server/index.mjs --production`。本机构建默认把 `DEPLOYMENT_MODE` 视为 `local`，前端使用同源相对路径 `/api`；如果显式覆盖该变量，修改后必须重新构建前端并重启 Node。生产进程提供静态资源、未知前端 GET 路径的 `index.html` 回退、`/admin` 页面和 `/api/health` 健康检查。

先在本机浏览器打开首页和 `/api/health`。健康检查只包含进程状态、运行秒数、磁盘剩余字节、部署模式和模型名，不应出现密钥、业务空间 ID 或访问口令。没有百炼配置时只能使用明确标注的演示，不能当作真实 AI 验收通过。

## 3. 开机自启与崩溃重启

以下示例中的仓库路径和 Node 路径必须替换为本机实际绝对路径。先完成一次手动启动和本机验收，再安装自启项。

### Linux：systemd 用户单元

创建 `~/.config/systemd/user/yaya.service`：

```ini
[Unit]
Description=Yaya Little Talks
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/home/family/yaya
EnvironmentFile=/home/family/yaya/.env
ExecStart=/usr/bin/node /home/family/yaya/server/index.mjs --production
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
```

执行 `loginctl enable-user linger family`，使用户服务在未登录图形界面时也能运行；再执行 `systemctl --user daemon-reload`、`systemctl --user enable --now yaya`。用 `systemctl --user status yaya` 和 `journalctl --user -u yaya` 检查状态与日志。Node 路径以 `command -v node` 的结果为准；若通过版本管理器安装，不能把交互式 shell 的临时 PATH 当成服务环境。

### macOS：launchd 用户代理

创建 `~/Library/LaunchAgents/com.family.yaya.plist`，替换路径后执行 `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.family.yaya.plist`：

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.family.yaya</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/local/bin/node</string>
    <string>/Users/family/yaya/server/index.mjs</string>
    <string>--production</string>
  </array>
  <key>WorkingDirectory</key><string>/Users/family/yaya</string>
  <key>EnvironmentVariables</key>
  <dict><key>DOTENV_CONFIG_PATH</key><string>/Users/family/yaya/.env</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>StandardOutPath</key><string>/Users/family/yaya/yaya.log</string>
  <key>StandardErrorPath</key><string>/Users/family/yaya/yaya-error.log</string>
</dict>
</plist>
```

`KeepAlive` 负责崩溃后拉起，`ThrottleInterval` 防止崩溃循环过快。Apple Silicon 上 Node 常见于 `/opt/homebrew/bin/node`，仍以 `command -v node` 为准。用户代理通常在用户登录后启动；需要无登录启动时，应改用经过本机验证的 LaunchDaemon 配置，而不是假定用户代理已经满足。

### Windows：任务计划程序

1. 打开“任务计划程序”，选择“创建任务”，命名为 `Yaya Little Talks`，选择“只在用户登录时运行”。
2. 新建“登录时”触发器。操作选择“启动程序”，程序填写 Node 的绝对路径，参数填写 `server\index.mjs --production`，“起始于”必须填写仓库根目录的绝对路径。
3. 在“条件”中取消“只有在计算机使用交流电源时才启动”之外不需要的限制，不要启用空闲后停止；在“设置”中启用“如果任务失败，按以下频率重新启动”，例如每分钟一次，并取消“运行超过即停止”。
4. 保存后右键运行，再从“任务计划程序”中结束该任务，确认失败重启策略符合预期；最后注销并重新登录，验证它确实自动启动。

`.env` 由项目的 `dotenv/config` 从工作目录加载，所以“起始于”不能为空。若任务显示正在运行但页面不可访问，先检查该字段和 Node 路径，不要通过关闭口令或放开防火墙来绕过问题。

## 4. 公网访问方案

| 方案 | 是否需公网 IP | HTTPS 与域名 | 备案与其他代价 | 结论 |
| --- | --- | --- | --- | --- |
| **Cloudflare Tunnel（默认）** | 不需要 | 使用 Cloudflare 托管域名和受信任 HTTPS | 不需要为家庭宽带另办公网 IP；使用中国大陆面向用户的域名/CDN 服务前，仍需自行确认适用的备案和服务条款 | 默认选择；隧道出站建连，不需路由器端口映射 |
| frp + 自有云服务器 + 自有域名 | 家庭侧不需要，云服务器需要 | 自行申请证书并配置反向代理 | 云服务器持续付费；如域名解析到中国大陆节点，通常涉及备案；需自行维护 frp 与证书 | 已有云服务器和运维能力时的备选 |
| Tailscale | 不需要 | 设备间加密；浏览器 HTTPS 取决于实际访问方案 | 手机需安装并登录 Tailscale，不是任何人都能直接打开的公网网址 | 只允许家人设备访问时的备选，不替代公开隧道 |

### 默认方案：Cloudflare Tunnel

1. 准备由自己控制、且 DNS 已托管到 Cloudflare 的域名，在 Cloudflare Zero Trust 控制台创建 **named tunnel**，为应用配置公开主机名。
2. 让隧道只反向代理本机 Node 的 HTTP 监听地址。TLS 终止在 Cloudflare，Node 与 `cloudflared` 位于同一台机器，因此本段无需对外证书。
3. 在本机 `.env` 中把 `TRUST_PROXY` 设为 `1`，因为 Cloudflare Tunnel 是此拓扑中唯一可信的一跳反向代理；否则 Express 可能把浏览器 HTTPS 来源误判成不同源。修改后重启 Node，并确认不要把该设置用于不可信代理或直连公网。
4. 按控制台为该操作系统生成的方式安装并启用 `cloudflared` 服务，使它开机自启和失败重启。隧道令牌只保存在本机服务配置中，不写入仓库。
5. 在家庭路由器上不配置端口转发，在防火墙中不开放 Node 的公网入站；通过隧道公开的主机名访问首页、完成一次会话，并检查 `/api/health`。
6. 同源访问不需要把站点加入额外白名单。只有确有一个独立的可信前端站点时，才在该机的 `ALLOWED_ORIGINS` 中列出其精确协议、域名和端口；空白名单会拒绝所有跨源请求。该白名单是请求来源限制，不是身份认证，也不替代 Cloudflare Access、应用口令和限流。

**不要用自签证书对外提供服务。`selfsigned` 和 `npm run dev:https` 仅限本地开发；对外必须使用浏览器信任的 HTTPS。**

**不要裸奔公网端口。不要在路由器上把 Node 端口直接映射到互联网，也不要为了排障关闭 Origin 校验、应用口令或限流。**

### 备选方案边界

- frp：云服务器只暴露受控的 frp/反向代理端口，用受信任证书和严格主机名路由；应用口令、限流和 Origin 校验仍保留。不要把 Node 调试端口或家庭内网整个暴露给 frp 对端。
- Tailscale：适合手机加入同一私有网络后访问，不代表公网可访问。不要把 Tailscale 的私网连通性当作手机 4G 公网隧道验收。

## 5. 环境变量清单

以下只列键名；实际值放在本机 `.env` 或相应服务管理器的安全配置中。

| 键名 | 用途 |
| --- | --- |
| `DASHSCOPE_API_KEY` | 百炼密钥，仅服务端读取 |
| `DASHSCOPE_WORKSPACE_ID` | 百炼业务空间 |
| `DASHSCOPE_REGION` | 百炼地域 |
| `DEPLOYMENT_MODE` | 本机或 Netlify 部署模式；前端构建时也读取 |
| `ALLOWED_ORIGINS` | 额外可信 Origin 白名单 |
| `APP_PASSPHRASE` | 家庭接口访问口令 |
| `ADMIN_PASSWORD` | 家长后台密码 |
| `PORT` | Node 监听端口 |
| `TRUST_PROXY` | 可信反向代理层数开关 |
| `PLANNER_MODEL` | 可选规划模型覆盖 |
| `TALKER_MODEL` | 可选对话模型覆盖 |
| `EMBEDDING_MODEL` | 可选向量模型覆盖 |
| `RAG_SERVICE_URL` | 可选远程引导检索地址 |
| `RAG_SERVICE_TOKEN` | 可选远程检索凭据 |
| `RAG_PYTHON` | 可选本机 Python 路径 |
| `HTTPS_KEY_FILE` | 可选受信任证书私钥路径，不用于自签证书对外服务 |
| `HTTPS_CERT_FILE` | 可选受信任证书链路径 |

## 6. 更新与验收

每次更新先运行 `npm test`，再执行 `npm ci`、`npm run build` 并重启 Node 与隧道服务。至少完成：

- 本机生产首页、静态资源、`/admin` 深层链接和前端未知路径回退可用；未知 `/api` 不返回 HTML 回退页。
- `/api/health` 字段正确且不含任何秘密；磁盘空间不足或进程异常时能及时发现。
- 笔记本合盖且接通电源后仍可访问；机器重启、Node 崩溃、`cloudflared` 崩溃和网络恢复后均能自动恢复。
- 手机关闭 Wi-Fi、使用 4G/5G，通过隧道 HTTPS 地址完整跑通一次真实会话，包括麦克风权限和发声。
- 用不在白名单中的 Origin 请求 API，确认返回 403；空白名单时任何跨源 Origin 都不能通过。
- 真实百炼验收必须由家长明确授权并配置真实凭据；构建成功、健康检查通过或演示会话成功都不能替代这一项。
