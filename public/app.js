// ============================================================
// WebRTC 学习演示 - 主逻辑
// ============================================================
// 核心概念：
// 1. 信令 (Signaling): 通过 WebSocket 交换连接信息
// 2. RTCPeerConnection: 管理点对点连接
// 3. MediaStream: 管理音视频流
// 4. RTCDataChannel: 点对点数据传输
// ============================================================

// --- 全局状态 ---
let ws = null;                  // WebSocket 连接（信令）
let peerConnection = null;      // RTCPeerConnection
let dataChannel = null;         // RTCDataChannel
let localStream = null;         // 本地媒体流
let screenStream = null;        // 屏幕共享流
let userId = '';
let roomName = '';
let audioEnabled = true;
let videoEnabled = true;
let statsInterval = null;

// --- ICE 服务器配置 ---
// STUN 服务器帮助发现公网 IP，用于 NAT 穿越
const rtcConfig = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

// --- DOM 元素 ---
const joinScreen = document.getElementById('join-screen');
const callScreen = document.getElementById('call-screen');
const roomInput = document.getElementById('room-input');
const nameInput = document.getElementById('name-input');
const joinBtn = document.getElementById('join-btn');
const localVideo = document.getElementById('local-video');
const remoteVideo = document.getElementById('remote-video');
const localLabel = document.getElementById('local-label');
const remoteLabel = document.getElementById('remote-label');
const toggleAudioBtn = document.getElementById('toggle-audio');
const toggleVideoBtn = document.getElementById('toggle-video');
const shareScreenBtn = document.getElementById('share-screen');
const hangUpBtn = document.getElementById('hang-up');
const chatInput = document.getElementById('chat-input');
const sendChatBtn = document.getElementById('send-chat');
const chatMessages = document.getElementById('chat-messages');
const logArea = document.getElementById('log');
const statsArea = document.getElementById('stats-area');

// --- 标签页切换 ---
document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach((c) => c.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById('tab-' + tab.dataset.tab).classList.add('active');
  });
});

// ============================================================
// 日志工具 — 在界面上显示信令过程，方便学习
// ============================================================
function log(text, type = 'info') {
  const entry = document.createElement('div');
  entry.className = 'log-entry ' + type;
  const time = new Date().toLocaleTimeString();
  entry.innerHTML = '<span class="time">[' + time + ']</span> ' + text;
  logArea.appendChild(entry);
  logArea.scrollTop = logArea.scrollHeight;
  console.log('[' + type.toUpperCase() + ']', text);
}

// ============================================================
// 1. 加入房间 — 获取本地媒体 + 连接信令服务器
// ============================================================
joinBtn.addEventListener('click', async () => {
  roomName = roomInput.value.trim() || 'demo';
  userId = nameInput.value.trim() || '用户' + Math.floor(Math.random() * 1000);

  try {
    // 第一步：获取本地摄像头和麦克风
    log('正在获取本地媒体流 (getUserMedia)...', 'info');
    localStream = await navigator.mediaDevices.getUserMedia({
      video: true,
      audio: true,
    });
    localVideo.srcObject = localStream;
    localLabel.textContent = userId + '（我）';
    log('✅ 本地媒体流获取成功', 'info');

    // 第二步：连接 WebSocket 信令服务器
    connectSignaling();

    // 切换界面
    joinScreen.classList.add('hidden');
    callScreen.classList.remove('hidden');
  } catch (err) {
    log('❌ 获取媒体失败: ' + err.message, 'error');
    alert('无法访问摄像头/麦克风: ' + err.message);
  }
});

// ============================================================
// 2. WebSocket 信令连接
// ============================================================
function connectSignaling() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(protocol + '//' + location.host);

  ws.onopen = () => {
    log('✅ 信令服务器已连接 (WebSocket)', 'info');
    // 加入房间
    ws.send(JSON.stringify({ type: 'join', room: roomName, userId }));
    log('📤 发送 join 消息，房间: ' + roomName, 'send');
  };

  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    handleSignalingMessage(message);
  };

  ws.onclose = () => {
    log('⚠️ 信令连接断开', 'error');
  };
}

// ============================================================
// 3. 处理信令消息 — WebRTC 连接建立的核心流程
// ============================================================
async function handleSignalingMessage(message) {
  switch (message.type) {
    case 'room-info':
      log('📥 房间信息: 当前 ' + message.users + ' 人', 'recv');
      if (message.users > 1) {
        // 房间里已有人，我作为发起方创建 Offer
        log('房间已有其他用户，开始创建连接...', 'info');
        await createPeerConnection();
        await createOffer();
      }
      break;

    case 'user-joined':
      log('📥 用户 ' + message.userId + ' 加入了房间', 'recv');
      remoteLabel.textContent = message.userId;
      // 新用户加入，等待对方发起 Offer
      if (!peerConnection) {
        await createPeerConnection();
      }
      break;

    case 'offer':
      // 收到 Offer，创建 Answer
      log('📥 收到 Offer (SDP)', 'recv');
      remoteLabel.textContent = message.userId;
      if (!peerConnection) {
        await createPeerConnection();
      }
      await peerConnection.setRemoteDescription(
        new RTCSessionDescription(message.sdp)
      );
      log('✅ 设置远端描述 (Remote Description)', 'info');
      await createAnswer();
      break;

    case 'answer':
      // 收到 Answer，连接协商完成
      log('📥 收到 Answer (SDP)', 'recv');
      await peerConnection.setRemoteDescription(
        new RTCSessionDescription(message.sdp)
      );
      log('✅ 设置远端描述，协商完成', 'info');
      break;

    case 'ice-candidate':
      // 收到 ICE 候选
      log('📥 收到 ICE 候选', 'recv');
      if (peerConnection) {
        await peerConnection.addIceCandidate(
          new RTCIceCandidate(message.candidate)
        );
        log('✅ 添加 ICE 候选', 'info');
      }
      break;

    case 'user-left':
      log('📥 用户 ' + message.userId + ' 离开了房间', 'recv');
      remoteLabel.textContent = '对方已离开';
      remoteVideo.srcObject = null;
      closePeerConnection();
      break;

    case 'chat':
      addChatMessage(message.userId, message.text, false);
      break;
  }
}

// ============================================================
// 4. 创建 RTCPeerConnection — WebRTC 的核心对象
// ============================================================
async function createPeerConnection() {
  log('🔧 创建 RTCPeerConnection', 'info');
  peerConnection = new RTCPeerConnection(rtcConfig);

  // 将本地媒体轨道添加到连接中
  localStream.getTracks().forEach((track) => {
    peerConnection.addTrack(track, localStream);
    log('  ➕ 添加本地轨道: ' + track.kind, 'info');
  });

  // 监听远端媒体轨道
  peerConnection.ontrack = (event) => {
    log('🎬 收到远端媒体轨道: ' + event.track.kind, 'recv');
    remoteVideo.srcObject = event.streams[0];
  };

  // 监听 ICE 候选 — NAT 穿越的关键
  peerConnection.onicecandidate = (event) => {
    if (event.candidate) {
      log('📤 发送 ICE 候选: ' + event.candidate.type, 'send');
      ws.send(JSON.stringify({
        type: 'ice-candidate',
        candidate: event.candidate,
      }));
    }
  };

  // 监听 ICE 连接状态变化
  peerConnection.oniceconnectionstatechange = () => {
    const state = peerConnection.iceConnectionState;
    log('🔄 ICE 连接状态: ' + state, 'info');
    if (state === 'connected' || state === 'completed') {
      log('🎉 点对点连接建立成功！', 'info');
      startStatsMonitor();
    }
    if (state === 'disconnected' || state === 'failed') {
      log('⚠️ 连接断开或失败', 'error');
      stopStatsMonitor();
    }
  };

  // 监听连接状态
  peerConnection.onconnectionstatechange = () => {
    log('🔄 连接状态: ' + peerConnection.connectionState, 'info');
  };

  // 创建 DataChannel — 用于点对点文本消息
  setupDataChannel();
}

// ============================================================
// 5. 创建 Offer — 发起方调用
// ============================================================
async function createOffer() {
  log('🔧 创建 Offer...', 'info');

  // 发起方创建 DataChannel
  dataChannel = peerConnection.createDataChannel('chat', {
    ordered: true,
  });
  log('  📡 创建 DataChannel: "chat"', 'info');
  bindDataChannelEvents(dataChannel);

  const offer = await peerConnection.createOffer();
  await peerConnection.setLocalDescription(offer);
  log('✅ 设置本地描述 (Local Description - Offer)', 'info');
  log('📤 发送 Offer', 'send');

  ws.send(JSON.stringify({
    type: 'offer',
    sdp: offer,
  }));
}

// ============================================================
// 6. 创建 Answer — 接收方调用
// ============================================================
async function createAnswer() {
  log('🔧 创建 Answer...', 'info');
  const answer = await peerConnection.createAnswer();
  await peerConnection.setLocalDescription(answer);
  log('✅ 设置本地描述 (Local Description - Answer)', 'info');
  log('📤 发送 Answer', 'send');

  ws.send(JSON.stringify({
    type: 'answer',
    sdp: answer,
  }));
}

// ============================================================
// 7. DataChannel — 点对点数据传输（不经过服务器）
// ============================================================
function setupDataChannel() {
  // 接收方通过此事件获取 DataChannel
  peerConnection.ondatachannel = (event) => {
    log('📡 收到远端 DataChannel: "' + event.channel.label + '"', 'recv');
    dataChannel = event.channel;
    bindDataChannelEvents(dataChannel);
  };
}

function bindDataChannelEvents(channel) {
  channel.onopen = () => {
    log('✅ DataChannel 已打开，可以发送消息', 'info');
  };
  channel.onclose = () => {
    log('⚠️ DataChannel 已关闭', 'info');
  };
  channel.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    addChatMessage(msg.sender, msg.text, false);
    log('📥 DataChannel 收到消息', 'recv');
  };
}

// ============================================================
// 8. 聊天功能（通过 DataChannel 发送）
// ============================================================
function addChatMessage(sender, text, isMine) {
  const div = document.createElement('div');
  div.className = 'chat-msg ' + (isMine ? 'mine' : 'theirs');
  div.innerHTML = '<div class="sender">' + sender + '</div><div>' + escapeHtml(text) + '</div>';
  chatMessages.appendChild(div);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function sendChat() {
  const text = chatInput.value.trim();
  if (!text) return;

  if (dataChannel && dataChannel.readyState === 'open') {
    // 通过 DataChannel 发送（点对点，不经过服务器）
    dataChannel.send(JSON.stringify({ sender: userId, text }));
    addChatMessage(userId, text, true);
    log('📤 DataChannel 发送消息', 'send');
  } else {
    // DataChannel 未就绪，通过信令服务器转发
    ws.send(JSON.stringify({ type: 'chat', text }));
    addChatMessage(userId, text, true);
    log('📤 通过信令服务器发送消息（DataChannel 未就绪）', 'send');
  }
  chatInput.value = '';
}

sendChatBtn.addEventListener('click', sendChat);
chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') sendChat();
});

// ============================================================
// 9. 媒体控制
// ============================================================
toggleAudioBtn.addEventListener('click', () => {
  audioEnabled = !audioEnabled;
  localStream.getAudioTracks().forEach((t) => (t.enabled = audioEnabled));
  toggleAudioBtn.textContent = audioEnabled ? '🎤' : '🔇';
  toggleAudioBtn.classList.toggle('off', !audioEnabled);
  log(audioEnabled ? '🎤 麦克风已开启' : '🔇 麦克风已关闭', 'info');
});

toggleVideoBtn.addEventListener('click', () => {
  videoEnabled = !videoEnabled;
  localStream.getVideoTracks().forEach((t) => (t.enabled = videoEnabled));
  toggleVideoBtn.textContent = videoEnabled ? '📷' : '🚫';
  toggleVideoBtn.classList.toggle('off', !videoEnabled);
  log(videoEnabled ? '📷 摄像头已开启' : '🚫 摄像头已关闭', 'info');
});

// ============================================================
// 10. 屏幕共享
// ============================================================
shareScreenBtn.addEventListener('click', async () => {
  if (screenStream) {
    // 停止屏幕共享，恢复摄像头
    stopScreenShare();
    return;
  }

  try {
    log('🖥️ 请求屏幕共享 (getDisplayMedia)...', 'info');
    screenStream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
    });

    const screenTrack = screenStream.getVideoTracks()[0];

    // 替换发送的视频轨道
    const sender = peerConnection
      .getSenders()
      .find((s) => s.track && s.track.kind === 'video');
    if (sender) {
      await sender.replaceTrack(screenTrack);
      log('✅ 已切换到屏幕共享', 'info');
    }

    // 本地预览也切换
    localVideo.srcObject = screenStream;
    shareScreenBtn.textContent = '📷';

    // 用户通过浏览器 UI 停止共享时恢复
    screenTrack.onended = () => {
      stopScreenShare();
    };
  } catch (err) {
    log('❌ 屏幕共享失败: ' + err.message, 'error');
  }
});

async function stopScreenShare() {
  if (!screenStream) return;
  screenStream.getTracks().forEach((t) => t.stop());
  screenStream = null;

  // 恢复摄像头轨道
  const cameraTrack = localStream.getVideoTracks()[0];
  const sender = peerConnection
    .getSenders()
    .find((s) => s.track && s.track.kind === 'video');
  if (sender && cameraTrack) {
    await sender.replaceTrack(cameraTrack);
  }
  localVideo.srcObject = localStream;
  shareScreenBtn.textContent = '🖥️';
  log('📷 已恢复摄像头', 'info');
}

// ============================================================
// 11. 连接状态监控
// ============================================================
function startStatsMonitor() {
  stopStatsMonitor();
  statsInterval = setInterval(async () => {
    if (!peerConnection) return;
    try {
      const stats = await peerConnection.getStats();
      let html = '';

      stats.forEach((report) => {
        if (report.type === 'candidate-pair' && report.state === 'succeeded') {
          html += '<div><span class="stat-label">传输协议:</span> <span class="stat-value">' + (report.protocol || 'N/A') + '</span></div>';
          html += '<div><span class="stat-label">往返时延:</span> <span class="stat-value">' + (report.currentRoundTripTime ? (report.currentRoundTripTime * 1000).toFixed(0) + ' ms' : 'N/A') + '</span></div>';
          html += '<div><span class="stat-label">已发送:</span> <span class="stat-value">' + formatBytes(report.bytesSent) + '</span></div>';
          html += '<div><span class="stat-label">已接收:</span> <span class="stat-value">' + formatBytes(report.bytesReceived) + '</span></div>';
        }
        if (report.type === 'inbound-rtp' && report.kind === 'video') {
          html += '<div><span class="stat-label">视频帧率:</span> <span class="stat-value">' + (report.framesPerSecond || 'N/A') + ' fps</span></div>';
          html += '<div><span class="stat-label">视频分辨率:</span> <span class="stat-value">' + (report.frameWidth || '?') + 'x' + (report.frameHeight || '?') + '</span></div>';
        }
      });

      html += '<div><span class="stat-label">ICE 状态:</span> <span class="stat-value">' + peerConnection.iceConnectionState + '</span></div>';
      html += '<div><span class="stat-label">信令状态:</span> <span class="stat-value">' + peerConnection.signalingState + '</span></div>';

      if (html) {
        statsArea.innerHTML = html;
      }
    } catch (e) {
      // ignore
    }
  }, 1000);
}

function stopStatsMonitor() {
  if (statsInterval) {
    clearInterval(statsInterval);
    statsInterval = null;
  }
}

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}

// ============================================================
// 12. 挂断 / 清理
// ============================================================
hangUpBtn.addEventListener('click', () => {
  closePeerConnection();
  if (localStream) {
    localStream.getTracks().forEach((t) => t.stop());
    localStream = null;
  }
  if (ws) {
    ws.close();
    ws = null;
  }
  stopStatsMonitor();
  callScreen.classList.add('hidden');
  joinScreen.classList.remove('hidden');
  log('📞 已挂断', 'info');
});

function closePeerConnection() {
  if (peerConnection) {
    peerConnection.close();
    peerConnection = null;
  }
  if (dataChannel) {
    dataChannel.close();
    dataChannel = null;
  }
  if (screenStream) {
    screenStream.getTracks().forEach((t) => t.stop());
    screenStream = null;
  }
  stopStatsMonitor();
}
