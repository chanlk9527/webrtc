// ============================================================
// WebRTC 公网测试演示 - 主逻辑
// ============================================================

const defaultAppConfig = {
  roomMaxUsers: 2,
  turnConfigured: false,
  secureOriginRequired: true,
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  ],
};

const FORCE_RELAY_STORAGE_KEY = 'webrtc-force-relay-mode';

const VIDEO_PROFILES = {
  constrained: {
    name: 'constrained',
    width: 480,
    height: 270,
    frameRate: 15,
    maxBitrate: 350000,
    maxFramerate: 15,
    degradationPreference: 'maintain-framerate',
    contentHint: 'motion',
  },
  balanced: {
    name: 'balanced',
    width: 640,
    height: 360,
    frameRate: 20,
    maxBitrate: 550000,
    maxFramerate: 20,
    degradationPreference: 'balanced',
    contentHint: 'motion',
  },
  standard: {
    name: 'standard',
    width: 960,
    height: 540,
    frameRate: 24,
    maxBitrate: 900000,
    maxFramerate: 24,
    degradationPreference: 'balanced',
    contentHint: 'motion',
  },
};

const SCREEN_SHARE_PROFILE = {
  width: 1280,
  height: 720,
  frameRate: 12,
  maxBitrate: 1500000,
  maxFramerate: 12,
  degradationPreference: 'maintain-resolution',
  contentHint: 'detail',
};

const AUDIO_CONSTRAINTS = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  channelCount: 1,
};

const VIDEO_PROFILE_SEQUENCE = [
  VIDEO_PROFILES.constrained,
  VIDEO_PROFILES.balanced,
  VIDEO_PROFILES.standard,
];

const ADAPTATION_THRESHOLDS = {
  poorRttMs: 350,
  goodRttMs: 150,
  poorJitterMs: 45,
  goodJitterMs: 20,
  poorPacketLoss: 0.08,
  goodPacketLoss: 0.02,
  poorFpsRatio: 0.7,
  goodFpsRatio: 0.9,
  downgradeCooldownMs: 5000,
  upgradeCooldownMs: 12000,
  poorObservationsToDowngrade: 2,
  goodObservationsToUpgrade: 4,
};

// --- 全局状态 ---
let ws = null;
let peerConnection = null;
let dataChannel = null;
let localStream = null;
let screenStream = null;
let userId = '';
let roomName = '';
let audioEnabled = true;
let videoEnabled = true;
let statsInterval = null;
let activeVideoProfile = VIDEO_PROFILES.balanced;
let appConfig = { ...defaultAppConfig };
let forceRelayMode = resolveInitialRelayMode();
let rtcConfig = buildRtcConfig(appConfig);
let lastLoggedTransportPath = '';
const statsSnapshots = new Map();
const adaptationState = {
  poorObservations: 0,
  goodObservations: 0,
  lastProfileChangeAt: 0,
};

// --- DOM 元素 ---
const joinScreen = document.getElementById('join-screen');
const callScreen = document.getElementById('call-screen');
const roomInput = document.getElementById('room-input');
const nameInput = document.getElementById('name-input');
const joinBtn = document.getElementById('join-btn');
const networkHint = document.getElementById('network-hint');
const forceRelayToggle = document.getElementById('force-relay-toggle');
const transportModeHint = document.getElementById('transport-mode-hint');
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

initializeTransportModeControls();
setJoinButtonLoading(true);
loadAppConfig();

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach((c) => c.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById('tab-' + tab.dataset.tab).classList.add('active');
  });
});

function log(text, type = 'info') {
  const entry = document.createElement('div');
  entry.className = 'log-entry ' + type;
  const time = new Date().toLocaleTimeString();
  entry.innerHTML = '<span class="time">[' + time + ']</span> ' + text;
  logArea.appendChild(entry);
  logArea.scrollTop = logArea.scrollHeight;
  console.log('[' + type.toUpperCase() + ']', text);
}

joinBtn.addEventListener('click', async () => {
  if (!isSecureMediaContext()) {
    updateNetworkHint('当前访问不是 HTTPS 安全上下文，手机浏览器无法打开摄像头和麦克风。');
    alert('请通过 HTTPS 域名访问当前页面后再测试。');
    return;
  }

  roomName = roomInput.value.trim() || 'demo';
  userId = nameInput.value.trim() || '用户' + Math.floor(Math.random() * 1000);

  if (!appConfig.turnConfigured) {
    log('⚠️ 当前未配置 TURN。公网环境下如果双方网络复杂，音视频可能连不上。', 'info');
  }

  if (forceRelayMode) {
    if (appConfig.turnConfigured) {
      log('🛰️ 已启用强制 TURN 转发：本次连接会跳过直连候选，只走 relay。', 'info');
    } else {
      log('⚠️ 已启用强制 TURN 转发，但当前未配置 TURN，这次连接大概率会失败。', 'error');
    }
  } else {
    log('🧭 当前使用自动连接策略：浏览器会优先尝试直连，必要时再回退到 TURN。', 'info');
  }

  try {
    activeVideoProfile = selectVideoProfile();
    const mediaConstraints = buildCameraConstraints(activeVideoProfile);
    log('正在获取本地媒体流 (getUserMedia)...', 'info');
    localStream = await navigator.mediaDevices.getUserMedia(mediaConstraints);
    await optimizeLocalStream(localStream, activeVideoProfile);
    localVideo.srcObject = localStream;
    localLabel.textContent = userId + '（我）';
    log('视频预设：' + describeVideoProfile(activeVideoProfile), 'info');
    log('✅ 本地媒体流获取成功', 'info');

    connectSignaling();

    joinScreen.classList.add('hidden');
    callScreen.classList.remove('hidden');
  } catch (err) {
    log('❌ 获取媒体失败: ' + err.message, 'error');
    alert('无法访问摄像头/麦克风: ' + err.message);
  }
});

function connectSignaling() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(protocol + '//' + location.host);

  ws.onopen = () => {
    log('✅ 信令服务器已连接 (WebSocket)', 'info');
    ws.send(JSON.stringify({ type: 'join', room: roomName, userId }));
    log('📤 发送 join 消息，房间: ' + roomName, 'send');
  };

  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    handleSignalingMessage(message);
  };

  ws.onerror = () => {
    log('❌ 信令连接异常，请检查公网入口或 HTTPS/WSS 配置', 'error');
  };

  ws.onclose = () => {
    log('⚠️ 信令连接断开', 'error');
  };
}

async function handleSignalingMessage(message) {
  switch (message.type) {
    case 'room-info':
      log('📥 房间信息: 当前 ' + message.users + ' 人', 'recv');
      if (message.users > 1) {
        log('房间已有其他用户，开始创建连接...', 'info');
        await createPeerConnection();
        await createOffer();
      }
      break;

    case 'room-full':
      log('⚠️ 房间已满，最多允许 ' + message.maxUsers + ' 人', 'error');
      alert('这个房间已满，请换一个房间名再试。');
      leaveCall(true);
      break;

    case 'user-joined':
      log('📥 用户 ' + message.userId + ' 加入了房间', 'recv');
      remoteLabel.textContent = message.userId;
      if (!peerConnection) {
        await createPeerConnection();
      }
      break;

    case 'offer':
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
      log('📥 收到 Answer (SDP)', 'recv');
      await peerConnection.setRemoteDescription(
        new RTCSessionDescription(message.sdp)
      );
      log('✅ 设置远端描述，协商完成', 'info');
      break;

    case 'ice-candidate':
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
      remoteLabel.textContent = '等待对方重新加入...';
      remoteVideo.srcObject = null;
      closePeerConnection();
      break;

    case 'chat':
      addChatMessage(message.userId, message.text, false);
      break;

    case 'error':
      log('❌ 服务器提示: ' + message.message, 'error');
      break;
  }
}

async function createPeerConnection() {
  log('🔧 创建 RTCPeerConnection（' + describeTransportMode() + '）', 'info');
  peerConnection = new RTCPeerConnection(rtcConfig);

  const senderTasks = [];
  localStream.getTracks().forEach((track) => {
    const sender = peerConnection.addTrack(track, localStream);
    senderTasks.push(configureSenderForTrack(sender, track, activeVideoProfile));
    log('  ➕ 添加本地轨道: ' + track.kind, 'info');
  });
  await Promise.allSettled(senderTasks);

  peerConnection.ontrack = (event) => {
    log('🎬 收到远端媒体轨道: ' + event.track.kind, 'recv');
    remoteVideo.srcObject = event.streams[0];
  };

  peerConnection.onicecandidate = (event) => {
    if (event.candidate) {
      log('📤 发送 ICE 候选: ' + event.candidate.type, 'send');
      ws.send(JSON.stringify({
        type: 'ice-candidate',
        candidate: event.candidate,
      }));
    }
  };

  peerConnection.onicecandidateerror = (event) => {
    const detail = event.errorText || event.url || '未知原因';
    log('❌ ICE 候选收集失败: ' + detail, 'error');
  };

  peerConnection.onicegatheringstatechange = () => {
    log('🔄 ICE 收集状态: ' + peerConnection.iceGatheringState, 'info');
  };

  peerConnection.oniceconnectionstatechange = () => {
    const state = peerConnection.iceConnectionState;
    log('🔄 ICE 连接状态: ' + state, 'info');
    if (state === 'connected' || state === 'completed') {
      log('🎉 媒体连接已建立，正在判定实际链路...', 'info');
      startStatsMonitor();
    }
    if (state === 'disconnected' || state === 'failed') {
      log('⚠️ 连接断开或失败', 'error');
      stopStatsMonitor();
    }
  };

  peerConnection.onconnectionstatechange = () => {
    log('🔄 连接状态: ' + peerConnection.connectionState, 'info');
  };

  setupDataChannel();
}

async function createOffer() {
  log('🔧 创建 Offer...', 'info');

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

function setupDataChannel() {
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
    dataChannel.send(JSON.stringify({ sender: userId, text }));
    addChatMessage(userId, text, true);
    log('📤 DataChannel 发送消息', 'send');
  } else if (ws) {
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

shareScreenBtn.addEventListener('click', async () => {
  if (screenStream) {
    stopScreenShare();
    return;
  }

  try {
    log('🖥️ 请求屏幕共享 (getDisplayMedia)...', 'info');
    screenStream = await navigator.mediaDevices.getDisplayMedia(buildScreenShareConstraints());

    const screenTrack = screenStream.getVideoTracks()[0];
    const sender = peerConnection
      .getSenders()
      .find((s) => s.track && s.track.kind === 'video');
    if (sender) {
      await sender.replaceTrack(screenTrack);
      await configureSenderForTrack(sender, screenTrack, SCREEN_SHARE_PROFILE);
      log('✅ 已切换到屏幕共享', 'info');
    }

    localVideo.srcObject = screenStream;
    shareScreenBtn.textContent = '📷';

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

  const cameraTrack = localStream.getVideoTracks()[0];
  const sender = peerConnection
    .getSenders()
    .find((s) => s.track && s.track.kind === 'video');
  if (sender && cameraTrack) {
    await sender.replaceTrack(cameraTrack);
    await configureSenderForTrack(sender, cameraTrack, activeVideoProfile);
  }
  localVideo.srcObject = localStream;
  shareScreenBtn.textContent = '🖥️';
  log('📷 已恢复摄像头', 'info');
}

function startStatsMonitor() {
  stopStatsMonitor();
  statsInterval = setInterval(async () => {
    if (!peerConnection) return;

    try {
      const stats = await peerConnection.getStats();
      const reports = new Map();

      stats.forEach((report) => {
        reports.set(report.id, report);
      });

      let html = '';
      const selectedCandidatePair = findSelectedCandidatePair(stats, reports);
      let outboundVideoReport = null;
      let remoteInboundVideoReport = null;
      let inboundVideoReport = null;
      if (selectedCandidatePair) {
        const localCandidate = reports.get(selectedCandidatePair.localCandidateId);
        const remoteCandidate = reports.get(selectedCandidatePair.remoteCandidateId);
        const transportPath = describeTransportPath(localCandidate, remoteCandidate);

        maybeLogTransportPath(transportPath, localCandidate, remoteCandidate);

        html += '<div><span class="stat-label">连接策略:</span> <span class="stat-value">' + describeTransportMode() + '</span></div>';
        html += '<div><span class="stat-label">当前链路:</span> <span class="stat-value">' + transportPath + '</span></div>';
        html += '<div><span class="stat-label">传输协议:</span> <span class="stat-value">' + (selectedCandidatePair.protocol || 'N/A') + '</span></div>';
        html += '<div><span class="stat-label">往返时延:</span> <span class="stat-value">' + formatMilliseconds(selectedCandidatePair.currentRoundTripTime) + '</span></div>';
        html += '<div><span class="stat-label">本地候选:</span> <span class="stat-value">' + ((localCandidate && localCandidate.candidateType) || 'N/A') + '</span></div>';
        html += '<div><span class="stat-label">远端候选:</span> <span class="stat-value">' + ((remoteCandidate && remoteCandidate.candidateType) || 'N/A') + '</span></div>';
        html += '<div><span class="stat-label">可用上行带宽:</span> <span class="stat-value">' + formatBitrateValue(selectedCandidatePair.availableOutgoingBitrate) + '</span></div>';
      }

      stats.forEach((report) => {
        if (report.type === 'outbound-rtp' && report.kind === 'video' && !report.isRemote) {
          outboundVideoReport = report;
          html += '<div><span class="stat-label">发送码率:</span> <span class="stat-value">' + measureBitrate('outbound-video', report.bytesSent, report.timestamp) + '</span></div>';
          html += '<div><span class="stat-label">发送帧率:</span> <span class="stat-value">' + (report.framesPerSecond || 'N/A') + ' fps</span></div>';
          html += '<div><span class="stat-label">编码分辨率:</span> <span class="stat-value">' + (report.frameWidth || '?') + 'x' + (report.frameHeight || '?') + '</span></div>';
        }

        if (report.type === 'remote-inbound-rtp' && report.kind === 'video') {
          remoteInboundVideoReport = report;
          html += '<div><span class="stat-label">远端丢包率:</span> <span class="stat-value">' + formatPacketLoss(report) + '</span></div>';
          html += '<div><span class="stat-label">远端 RTT:</span> <span class="stat-value">' + formatMilliseconds(report.roundTripTime) + '</span></div>';
        }

        if (report.type === 'inbound-rtp' && report.kind === 'video' && !report.isRemote) {
          inboundVideoReport = report;
          html += '<div><span class="stat-label">接收码率:</span> <span class="stat-value">' + measureBitrate('inbound-video', report.bytesReceived, report.timestamp) + '</span></div>';
          html += '<div><span class="stat-label">视频帧率:</span> <span class="stat-value">' + (report.framesPerSecond || 'N/A') + ' fps</span></div>';
          html += '<div><span class="stat-label">视频分辨率:</span> <span class="stat-value">' + (report.frameWidth || '?') + 'x' + (report.frameHeight || '?') + '</span></div>';
          html += '<div><span class="stat-label">接收抖动:</span> <span class="stat-value">' + formatMilliseconds(report.jitter) + '</span></div>';
        }
      });

      await maybeAdaptVideoProfile(
        buildAdaptationMetrics(
          selectedCandidatePair,
          outboundVideoReport,
          remoteInboundVideoReport,
          inboundVideoReport
        )
      );

      html += '<div><span class="stat-label">ICE 状态:</span> <span class="stat-value">' + peerConnection.iceConnectionState + '</span></div>';
      html += '<div><span class="stat-label">信令状态:</span> <span class="stat-value">' + peerConnection.signalingState + '</span></div>';
      html += '<div><span class="stat-label">视频预设:</span> <span class="stat-value">' + describeVideoProfile(activeVideoProfile) + '</span></div>';

      if (html) {
        statsArea.innerHTML = html;
      }
    } catch (error) {
      // ignore
    }
  }, 1000);
}

function stopStatsMonitor() {
  if (statsInterval) {
    clearInterval(statsInterval);
    statsInterval = null;
  }
  lastLoggedTransportPath = '';
  statsSnapshots.clear();
  adaptationState.goodObservations = 0;
  adaptationState.poorObservations = 0;
}

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}

hangUpBtn.addEventListener('click', () => {
  leaveCall(true);
  log('📞 已挂断', 'info');
});

function leaveCall(resetToJoinScreen = false) {
  closePeerConnection();
  stopLocalMedia();
  closeSocket();
  stopStatsMonitor();

  localVideo.srcObject = null;
  remoteVideo.srcObject = null;
  remoteLabel.textContent = '等待对方加入...';
  shareScreenBtn.textContent = '🖥️';
  audioEnabled = true;
  videoEnabled = true;
  activeVideoProfile = VIDEO_PROFILES.balanced;
  adaptationState.lastProfileChangeAt = 0;
  toggleAudioBtn.textContent = '🎤';
  toggleVideoBtn.textContent = '📷';
  toggleAudioBtn.classList.remove('off');
  toggleVideoBtn.classList.remove('off');

  if (resetToJoinScreen) {
    callScreen.classList.add('hidden');
    joinScreen.classList.remove('hidden');
  }
}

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
}

function stopLocalMedia() {
  if (localStream) {
    localStream.getTracks().forEach((t) => t.stop());
    localStream = null;
  }
}

function closeSocket() {
  if (!ws) return;

  const currentSocket = ws;
  ws = null;
  currentSocket.onclose = null;
  currentSocket.close();
}

async function loadAppConfig() {
  let warningMessage = '';

  try {
    const response = await fetch('/config', { cache: 'no-store' });
    if (!response.ok) {
      throw new Error('HTTP ' + response.status);
    }

    const remoteConfig = await response.json();
    appConfig = normalizeAppConfig(remoteConfig);
    rtcConfig = buildRtcConfig(appConfig);
  } catch (error) {
    warningMessage = '服务端配置读取失败，已退回默认 STUN 配置。';
    appConfig = { ...defaultAppConfig };
    rtcConfig = buildRtcConfig(appConfig);
    console.error(error);
  }

  updateTransportModeHint();
  updateNetworkHint(warningMessage);
  setJoinButtonLoading(false);
}

function normalizeAppConfig(config) {
  const roomMaxUsers = Number(config.roomMaxUsers);
  return {
    roomMaxUsers: roomMaxUsers > 1 ? roomMaxUsers : defaultAppConfig.roomMaxUsers,
    turnConfigured: Boolean(config.turnConfigured),
    secureOriginRequired: config.secureOriginRequired !== false,
    iceServers: normalizeIceServers(config.iceServers),
  };
}

function normalizeIceServers(iceServers) {
  if (!Array.isArray(iceServers) || iceServers.length === 0) {
    return defaultAppConfig.iceServers;
  }

  const normalized = iceServers.filter((server) => server && server.urls);
  return normalized.length > 0 ? normalized : defaultAppConfig.iceServers;
}

function buildRtcConfig(config) {
  return {
    iceServers: normalizeIceServers(config.iceServers),
    iceTransportPolicy: forceRelayMode ? 'relay' : 'all',
    bundlePolicy: 'max-bundle',
    iceCandidatePoolSize: 4,
  };
}

function resolveInitialRelayMode() {
  try {
    const transportParam = new URLSearchParams(window.location.search).get('transport');
    if (transportParam) {
      const normalized = transportParam.trim().toLowerCase();
      if (normalized === 'relay' || normalized === 'turn') {
        return true;
      }
      if (normalized === 'auto' || normalized === 'all') {
        return false;
      }
    }

    return window.localStorage.getItem(FORCE_RELAY_STORAGE_KEY) === 'true';
  } catch (error) {
    return false;
  }
}

function initializeTransportModeControls() {
  if (!forceRelayToggle || !transportModeHint) {
    return;
  }

  forceRelayToggle.checked = forceRelayMode;
  forceRelayToggle.addEventListener('change', () => {
    forceRelayMode = forceRelayToggle.checked;
    rtcConfig = buildRtcConfig(appConfig);
    persistRelayMode(forceRelayMode);
    updateTransportModeHint();
    updateNetworkHint();
  });

  updateTransportModeHint();
}

function persistRelayMode(enabled) {
  try {
    window.localStorage.setItem(FORCE_RELAY_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch (error) {
    console.warn('relay mode preference save failed:', error.message);
  }
}

function describeTransportMode() {
  return forceRelayMode ? '强制 TURN 转发' : '自动协商（优先直连）';
}

function updateTransportModeHint() {
  if (!transportModeHint) {
    return;
  }

  if (forceRelayMode) {
    transportModeHint.textContent = appConfig.turnConfigured
      ? '开启后浏览器只会收集 relay 候选，不再尝试 host / srflx 直连路径。'
      : '开启后会强制只走 relay；但当前还没配 TURN，这种模式下通常无法连通。';
    return;
  }

  transportModeHint.textContent = '默认模式会优先尝试局域网直连或 NAT 打洞，走不通时才可能回退到 TURN 中继。';
}

function selectVideoProfile() {
  const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  if (!connection) {
    return VIDEO_PROFILES.balanced;
  }

  if (connection.saveData) {
    return VIDEO_PROFILES.constrained;
  }

  if (connection.effectiveType === 'slow-2g' || connection.effectiveType === '2g') {
    return VIDEO_PROFILES.constrained;
  }

  if (connection.effectiveType === '3g') {
    return VIDEO_PROFILES.balanced;
  }

  return VIDEO_PROFILES.standard;
}

function buildCameraConstraints(profile) {
  return {
    video: {
      width: { ideal: profile.width, max: profile.width },
      height: { ideal: profile.height, max: profile.height },
      frameRate: { ideal: profile.frameRate, max: profile.frameRate },
      facingMode: 'user',
    },
    audio: AUDIO_CONSTRAINTS,
  };
}

function buildScreenShareConstraints() {
  return {
    video: {
      width: { ideal: SCREEN_SHARE_PROFILE.width, max: SCREEN_SHARE_PROFILE.width },
      height: { ideal: SCREEN_SHARE_PROFILE.height, max: SCREEN_SHARE_PROFILE.height },
      frameRate: { ideal: SCREEN_SHARE_PROFILE.frameRate, max: SCREEN_SHARE_PROFILE.frameRate },
    },
    audio: false,
  };
}

async function optimizeLocalStream(stream, profile) {
  const videoTrack = stream.getVideoTracks()[0];
  if (videoTrack) {
    try {
      await videoTrack.applyConstraints({
        width: { ideal: profile.width, max: profile.width },
        height: { ideal: profile.height, max: profile.height },
        frameRate: { ideal: profile.frameRate, max: profile.frameRate },
      });
    } catch (error) {
      console.warn('video track constraints update failed:', error.message);
    }
    setTrackContentHint(videoTrack, profile.contentHint);
  }

  const audioTrack = stream.getAudioTracks()[0];
  if (audioTrack) {
    setTrackContentHint(audioTrack, 'speech');
  }
}

async function configureSenderForTrack(sender, track, profile) {
  if (!sender || !track) return;

  if (track.kind === 'audio') {
    setTrackContentHint(track, 'speech');
    return;
  }

  const parameters = sender.getParameters();
  const encoding = Array.isArray(parameters.encodings) && parameters.encodings[0]
    ? { ...parameters.encodings[0] }
    : {};

  parameters.encodings = [
    {
      ...encoding,
      maxBitrate: profile.maxBitrate,
      maxFramerate: profile.maxFramerate,
      scaleResolutionDownBy: 1,
    },
  ];
  parameters.degradationPreference = profile.degradationPreference;
  setTrackContentHint(track, profile.contentHint);

  try {
    await sender.setParameters(parameters);
  } catch (error) {
    console.warn('sender.setParameters failed:', error.message);
  }
}

function setTrackContentHint(track, hint) {
  if (!track || !hint) return;

  try {
    track.contentHint = hint;
  } catch (error) {
    console.warn('contentHint update failed:', error.message);
  }
}

function describeVideoProfile(profile) {
  return profile.width + 'x' + profile.height + ' / ' + profile.frameRate + 'fps / ' + Math.round(profile.maxBitrate / 1000) + ' kbps';
}

function findSelectedCandidatePair(stats, reports) {
  let selectedCandidatePair = null;

  stats.forEach((report) => {
    if (selectedCandidatePair || report.type !== 'transport' || !report.selectedCandidatePairId) return;
    selectedCandidatePair = reports.get(report.selectedCandidatePairId) || null;
  });

  if (selectedCandidatePair) {
    return selectedCandidatePair;
  }

  stats.forEach((report) => {
    if (selectedCandidatePair || report.type !== 'candidate-pair' || report.state !== 'succeeded') return;
    if (report.nominated || report.selected) {
      selectedCandidatePair = report;
    }
  });

  return selectedCandidatePair;
}

function describeTransportPath(localCandidate, remoteCandidate) {
  const candidateTypes = [localCandidate, remoteCandidate]
    .map((candidate) => candidate && candidate.candidateType)
    .filter(Boolean);

  if (candidateTypes.length === 0) {
    return 'N/A';
  }

  if (candidateTypes.includes('relay')) {
    return 'TURN 转发';
  }

  if (candidateTypes.includes('srflx') || candidateTypes.includes('prflx')) {
    return 'NAT 打洞 / 公网直连';
  }

  if (candidateTypes.includes('host')) {
    return '局域网直连';
  }

  return candidateTypes.join(' / ');
}

function maybeLogTransportPath(transportPath, localCandidate, remoteCandidate) {
  if (!transportPath || transportPath === 'N/A' || transportPath === lastLoggedTransportPath) {
    return;
  }

  lastLoggedTransportPath = transportPath;

  const localType = (localCandidate && localCandidate.candidateType) || 'N/A';
  const remoteType = (remoteCandidate && remoteCandidate.candidateType) || 'N/A';
  log('🛰️ 实际媒体链路: ' + transportPath + '（本地 ' + localType + ' / 远端 ' + remoteType + '）', 'info');
}

function measureBitrate(key, bytes, timestamp) {
  if (typeof bytes !== 'number' || typeof timestamp !== 'number') {
    return 'N/A';
  }

  const previous = statsSnapshots.get(key);
  statsSnapshots.set(key, { bytes, timestamp });

  if (!previous || timestamp <= previous.timestamp || bytes < previous.bytes) {
    return 'N/A';
  }

  const bitsPerSecond = ((bytes - previous.bytes) * 8 * 1000) / (timestamp - previous.timestamp);
  return formatBitrateValue(bitsPerSecond);
}

function formatBitrateValue(bitsPerSecond) {
  if (!bitsPerSecond || !Number.isFinite(bitsPerSecond)) {
    return 'N/A';
  }

  if (bitsPerSecond >= 1000000) {
    return (bitsPerSecond / 1000000).toFixed(2) + ' Mbps';
  }

  return Math.round(bitsPerSecond / 1000) + ' kbps';
}

function formatMilliseconds(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) {
    return 'N/A';
  }

  return (seconds * 1000).toFixed(0) + ' ms';
}

function formatPacketLoss(report) {
  if (typeof report?.fractionLost === 'number' && Number.isFinite(report.fractionLost)) {
    return (report.fractionLost * 100).toFixed(1) + '%';
  }

  const lost = Number(report?.packetsLost);
  const received = Number(report?.packetsReceived);
  if (!Number.isFinite(lost) || !Number.isFinite(received) || lost < 0 || received < 0) {
    return 'N/A';
  }

  const total = lost + received;
  if (total <= 0) {
    return '0%';
  }

  return ((lost / total) * 100).toFixed(1) + '%';
}

function getPacketLossFraction(report) {
  if (typeof report?.fractionLost === 'number' && Number.isFinite(report.fractionLost)) {
    return report.fractionLost;
  }

  const lost = Number(report?.packetsLost);
  const received = Number(report?.packetsReceived);
  if (!Number.isFinite(lost) || !Number.isFinite(received) || lost < 0 || received < 0) {
    return null;
  }

  const total = lost + received;
  if (total <= 0) {
    return 0;
  }

  return lost / total;
}

function buildAdaptationMetrics(selectedCandidatePair, outboundVideoReport, remoteInboundVideoReport, inboundVideoReport) {
  return {
    roundTripTimeMs: Math.round(
      ((selectedCandidatePair && selectedCandidatePair.currentRoundTripTime) ||
        (remoteInboundVideoReport && remoteInboundVideoReport.roundTripTime) ||
        0) * 1000
    ) || null,
    jitterMs: Math.round(((inboundVideoReport && inboundVideoReport.jitter) || 0) * 1000) || null,
    packetLossFraction: getPacketLossFraction(remoteInboundVideoReport),
    availableOutgoingBitrate: selectedCandidatePair ? selectedCandidatePair.availableOutgoingBitrate || null : null,
    outboundFps: outboundVideoReport ? outboundVideoReport.framesPerSecond || null : null,
  };
}

async function maybeAdaptVideoProfile(metrics) {
  if (!metrics || screenStream) return;

  const now = Date.now();
  const poorNetwork =
    (metrics.roundTripTimeMs !== null && metrics.roundTripTimeMs >= ADAPTATION_THRESHOLDS.poorRttMs) ||
    (metrics.jitterMs !== null && metrics.jitterMs >= ADAPTATION_THRESHOLDS.poorJitterMs) ||
    (metrics.packetLossFraction !== null && metrics.packetLossFraction >= ADAPTATION_THRESHOLDS.poorPacketLoss) ||
    (metrics.availableOutgoingBitrate !== null && metrics.availableOutgoingBitrate < activeVideoProfile.maxBitrate * 0.85) ||
    (metrics.outboundFps !== null && metrics.outboundFps < activeVideoProfile.frameRate * ADAPTATION_THRESHOLDS.poorFpsRatio);

  const goodNetwork =
    (metrics.roundTripTimeMs === null || metrics.roundTripTimeMs <= ADAPTATION_THRESHOLDS.goodRttMs) &&
    (metrics.jitterMs === null || metrics.jitterMs <= ADAPTATION_THRESHOLDS.goodJitterMs) &&
    (metrics.packetLossFraction === null || metrics.packetLossFraction <= ADAPTATION_THRESHOLDS.goodPacketLoss) &&
    (metrics.availableOutgoingBitrate === null || metrics.availableOutgoingBitrate > activeVideoProfile.maxBitrate * 1.6) &&
    (metrics.outboundFps === null || metrics.outboundFps >= activeVideoProfile.frameRate * ADAPTATION_THRESHOLDS.goodFpsRatio);

  if (poorNetwork) {
    adaptationState.poorObservations += 1;
    adaptationState.goodObservations = 0;

    if (
      adaptationState.poorObservations >= ADAPTATION_THRESHOLDS.poorObservationsToDowngrade &&
      now - adaptationState.lastProfileChangeAt >= ADAPTATION_THRESHOLDS.downgradeCooldownMs
    ) {
      const lowerProfile = getAdjacentVideoProfile(-1);
      if (lowerProfile) {
        await updateActiveVideoProfile(lowerProfile, '网络波动，自动降档');
      }
    }
    return;
  }

  if (goodNetwork) {
    adaptationState.goodObservations += 1;
    adaptationState.poorObservations = 0;

    if (
      adaptationState.goodObservations >= ADAPTATION_THRESHOLDS.goodObservationsToUpgrade &&
      now - adaptationState.lastProfileChangeAt >= ADAPTATION_THRESHOLDS.upgradeCooldownMs
    ) {
      const higherProfile = getAdjacentVideoProfile(1);
      if (higherProfile) {
        await updateActiveVideoProfile(higherProfile, '网络稳定，自动升档');
      }
    }
    return;
  }

  adaptationState.goodObservations = 0;
  adaptationState.poorObservations = 0;
}

function getAdjacentVideoProfile(direction) {
  const currentIndex = VIDEO_PROFILE_SEQUENCE.findIndex((profile) => profile.name === activeVideoProfile.name);
  if (currentIndex === -1) {
    return null;
  }

  const nextProfile = VIDEO_PROFILE_SEQUENCE[currentIndex + direction];
  return nextProfile || null;
}

async function updateActiveVideoProfile(nextProfile, reason) {
  if (!nextProfile || nextProfile.name === activeVideoProfile.name) {
    return;
  }

  activeVideoProfile = nextProfile;
  adaptationState.lastProfileChangeAt = Date.now();
  adaptationState.goodObservations = 0;
  adaptationState.poorObservations = 0;

  if (localStream) {
    await optimizeLocalStream(localStream, activeVideoProfile);
  }

  if (peerConnection) {
    const videoSender = peerConnection
      .getSenders()
      .find((sender) => sender.track && sender.track.kind === 'video');

    if (videoSender && videoSender.track === localStream?.getVideoTracks?.()[0]) {
      await configureSenderForTrack(videoSender, videoSender.track, activeVideoProfile);
    }
  }

  log('网络自适应：' + reason + '，切换为 ' + describeVideoProfile(activeVideoProfile), 'info');
}

function updateNetworkHint(extraWarning = '') {
  const warnings = [];
  const meta = [
    '房间上限：' + appConfig.roomMaxUsers + ' 人',
    'ICE 服务器：' + appConfig.iceServers.length + ' 组' + (appConfig.turnConfigured ? '（含 TURN）' : '（仅 STUN）'),
    '连接策略：' + describeTransportMode(),
    '当前入口：' + location.host,
  ];

  if (!isSecureMediaContext()) {
    warnings.push('当前页面不是 HTTPS 安全上下文，手机浏览器无法获取摄像头和麦克风权限。');
  }

  if (forceRelayMode && !appConfig.turnConfigured) {
    warnings.push('已开启强制 TURN 转发，但当前未配置 TURN，这种模式下通常无法建立连接。');
  } else if (!appConfig.turnConfigured) {
    warnings.push('当前未配置 TURN。公网跨运营商或复杂 NAT 环境下，音视频可能无法连通。');
  }

  if (extraWarning) {
    warnings.push(extraWarning);
  }

  if (warnings.length === 0) {
    networkHint.className = 'network-hint network-hint-ok';
    networkHint.innerHTML = '当前配置已适合公网测试。<div class="network-meta">' + meta.join('<br>') + '</div>';
    return;
  }

  networkHint.className = 'network-hint network-hint-warning';
  networkHint.innerHTML = warnings.join('<br>') + '<div class="network-meta">' + meta.join('<br>') + '</div>';
}

function setJoinButtonLoading(isLoading) {
  joinBtn.disabled = isLoading;
  joinBtn.textContent = isLoading ? '加载配置中...' : '加入房间';
}

function isSecureMediaContext() {
  return window.isSecureContext || location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
}
