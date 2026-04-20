# WebRTC 学习演示项目

一个用于学习 WebRTC 核心概念的交互式演示项目。

## 功能

- 📹 点对点视频通话
- 🎤 音频通话 + 静音控制
- 🖥️ 屏幕共享
- 💬 DataChannel 文本聊天（点对点，不经过服务器）
- 📋 实时信令日志（可视化 Offer/Answer/ICE 流程）
- 📊 连接状态监控（延迟、帧率、分辨率等）

## 快速开始

```bash
npm install
npm start
```

打开 http://localhost:3000，在两个浏览器标签页中加入同一个房间即可测试。

## 项目结构

```
├── server.js          # Node.js 信令服务器（HTTP + WebSocket）
├── public/
│   ├── index.html     # 页面结构
│   ├── style.css      # 样式
│   └── app.js         # WebRTC 核心逻辑（有详细注释）
└── package.json
```

## WebRTC 连接流程

```
用户A                    信令服务器                    用户B
  |                         |                          |
  |--- join room ---------->|                          |
  |                         |<-------- join room ------|
  |                         |                          |
  |  创建 PeerConnection    |                          |
  |  创建 Offer (SDP)       |                          |
  |--- offer -------------->|---------- offer -------->|
  |                         |     创建 PeerConnection  |
  |                         |     创建 Answer (SDP)    |
  |<------------- answer ---|<-------- answer ---------|
  |                         |                          |
  |--- ICE candidate ------>|--- ICE candidate ------->|
  |<------ ICE candidate ---|<----- ICE candidate -----|
  |                         |                          |
  |<========== 点对点连接建立（音视频 + DataChannel）==>|
```

## 核心概念

| 概念 | 说明 |
|------|------|
| **Signaling** | 通过 WebSocket 交换 SDP 和 ICE 信息，WebRTC 本身不定义信令协议 |
| **SDP (Session Description Protocol)** | 描述媒体能力（编解码器、分辨率等） |
| **Offer/Answer** | 发起方创建 Offer，接收方创建 Answer，完成媒体协商 |
| **ICE (Interactive Connectivity Establishment)** | 发现可用的网络路径，穿越 NAT |
| **STUN** | 帮助发现公网 IP 地址 |
| **TURN** | 当直连失败时，通过中继服务器转发数据 |
| **DataChannel** | 基于 SCTP 的点对点数据传输，不经过服务器 |
