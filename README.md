# WebRTC 公网测试版

这是一个适合“你电脑运行服务，两台公网手机访问同一个房间测试”的 WebRTC 演示项目。

它现在具备这些能力：

- 点对点音视频通话
- DataChannel 文本聊天
- 屏幕共享
- 房间人数上限控制（默认 2 人）
- 服务端下发 ICE 配置
- 支持 `.env` / `.env.local` 配置
- 支持两种公网部署方式
  - 本地 HTTP + 外部 HTTPS 反向代理 / 隧道
  - 本地直接启用 HTTPS

## 先说结论

如果你要让两台手机通过公网访问你电脑上的这个项目，至少需要满足下面两点：

1. 手机访问的页面必须是 `HTTPS`
2. 为了提高公网连通率，最好配置 `TURN`

只配 STUN 也可能偶尔成功，但公网跨运营商、复杂 NAT、移动网络场景下，经常会失败。

## 快速开始

```bash
npm install
npm start
```

默认会启动在：

```text
http://localhost:3000
```

本地接口：

- `GET /health`：健康检查
- `GET /config`：前端读取的 ICE / 房间配置

## 配置方式

服务端会自动读取项目根目录下的：

- `.env`
- `.env.local`

你可以先复制一份示例：

```text
.env.example -> .env
```

## 关键环境变量

| 变量 | 作用 | 默认值 |
|------|------|--------|
| `HOST` | 监听地址 | `0.0.0.0` |
| `PORT` | 服务端口 | `3000` |
| `ROOM_MAX_USERS` | 房间最大人数 | `2` |
| `METERED_DOMAIN` | Metered 域名 | 空 |
| `METERED_API_KEY` | Metered Credential API Key | 空 |
| `METERED_REGION` | Metered 区域参数 | 空 |
| `STUN_URLS` | 逗号分隔的 STUN 地址 | Google STUN |
| `TURN_URLS` | 逗号分隔的 TURN 地址 | 空 |
| `TURN_USERNAME` | TURN 用户名 | 空 |
| `TURN_CREDENTIAL` | TURN 密码 | 空 |
| `HTTPS` | 是否本地启用 HTTPS | `false` |
| `SSL_KEY_PATH` | 本地 HTTPS 私钥路径 | 空 |
| `SSL_CERT_PATH` | 本地 HTTPS 证书路径 | 空 |
| `SSL_CA_PATH` | 可选 CA 证书路径 | 空 |

## 推荐公网接入方式

### 方式 A：本地跑 HTTP，由外部入口提供 HTTPS

这是最适合“电脑本地运行、手机公网访问”的方式。

做法是：

1. 本项目继续在你电脑上跑 `http://localhost:3000`
2. 你再用任意支持 HTTPS 的反向代理 / 隧道，把公网 HTTPS 地址转发到本地 `3000`
3. 两台手机都访问同一个 HTTPS 地址

优点：

- 不需要自己在本机处理 TLS 证书
- 前端页面和 WebSocket 都会自动走同源地址
- 更适合临时测试

注意：

- 这种方式下，本项目本地依然可以是 HTTP
- 但手机端访问的公网地址必须是 HTTPS

### 方式 B：本地直接启用 HTTPS

如果你已经有本机证书，也可以直接启用：

```powershell
$env:HTTPS="true"
$env:SSL_KEY_PATH="certs\\server-key.pem"
$env:SSL_CERT_PATH="certs\\server-cert.pem"
npm start
```

然后再把这个 HTTPS 服务暴露到公网。

## TURN 配置示例

### Metered 集成

项目已经支持服务端通过 Metered REST API 动态获取 ICE Servers。

把下面这些值放进 `.env.local` 即可：

```dotenv
METERED_DOMAIN=your-app-name.metered.live
METERED_API_KEY=your-metered-api-key
METERED_REGION=standard
```

服务端会在 `/config` 接口里把 Metered 返回的 ICE Servers 转给前端。  
这样浏览器不会直接拿到你的 Metered API Key。

如果 Metered API 暂时不可用，服务端会自动回退到本地配置的 `STUN_URLS / TURN_URLS / TURN_USERNAME / TURN_CREDENTIAL`。

在 PowerShell 中：

```powershell
$env:TURN_URLS="turn:your-turn-host:3478?transport=udp,turn:your-turn-host:3478?transport=tcp"
$env:TURN_USERNAME="your-username"
$env:TURN_CREDENTIAL="your-password"
npm start
```

如果使用 `.env`，可以写成：

```dotenv
TURN_URLS=turn:your-turn-host:3478?transport=udp,turn:your-turn-host:3478?transport=tcp
TURN_USERNAME=your-username
TURN_CREDENTIAL=your-password
```

## 典型公网测试流程

1. 在电脑上配置 `.env`
2. 至少填好 `TURN_URLS`、`TURN_USERNAME`、`TURN_CREDENTIAL`
3. 启动项目：`npm start`
4. 把本地 `3000` 端口通过 HTTPS 公网入口暴露出去
5. 两台手机打开同一个 HTTPS 页面
6. 输入同一个房间名
7. 分别允许摄像头和麦克风权限
8. 观察右侧状态面板

如果连接成功，状态里通常会看到：

- `ICE 状态: connected` 或 `completed`
- 视频帧率和分辨率有值
- 候选类型可能会显示 `relay`、`srflx` 或 `host`

其中：

- `relay` 通常代表走了 TURN 中继
- `srflx` 通常代表 STUN 打洞成功
- `host` 通常代表更偏本地网络路径

## 对比直连和 TURN 转发

加入房间前，首页新增了“强制 TURN 转发（relay only）”开关。

- 关闭时：使用默认 ICE 策略，优先尝试局域网直连或 NAT 打洞，必要时才回退到 TURN
- 开启时：前端会把 `iceTransportPolicy` 强制设为 `relay`，只收集 relay 候选，方便直接观察“只走中继”的效果

连接建立后，右侧“状态”面板会额外显示：

- 当前“连接策略”是自动协商还是强制 relay
- 当前“链路”是局域网直连、NAT 打洞，还是 TURN 转发

如果你想直接通过 URL 固定模式，也可以在地址后面带上：

- `?transport=auto`
- `?transport=relay`

## 手机上要注意的事

- 手机浏览器必须通过 HTTPS 访问
- 第一次进入会弹出摄像头/麦克风权限
- iPhone 和部分 Android 浏览器对屏幕共享支持有限
- 如果一台用 Wi-Fi、一台用移动网络，更能测出 TURN 是否配置正确

## 常见问题

### 页面能打开，但摄像头打不开

通常是因为当前不是安全上下文：

- 你在手机上访问了 HTTP 地址
- 或者 HTTPS 配置有问题

### 两台手机都进房间了，但一直连不上

最常见原因：

- 没有配置 TURN
- TURN 用户名或密码不对
- TURN 服务器端口未放通
- 公网入口只转了网页，没有正确支持 WebSocket

### 第三个人进不来

默认房间上限是 2 人。  
如果你要多人房间，可以把：

```dotenv
ROOM_MAX_USERS=2
```

改大一些，但当前前端仍然是“单对单”布局，适合 2 人测试。

## 项目结构

```text
├── server.js
├── public/
│   ├── index.html
│   ├── style.css
│   └── app.js
├── .env.example
└── package.json
```
