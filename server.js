const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');

const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DEFAULT_STUN_URLS = [
  'stun:stun.l.google.com:19302',
  'stun:stun1.l.google.com:19302',
];
const CONFIG_CACHE_TTL_MS = Math.max(30000, Number(process.env.CONFIG_CACHE_TTL_MS || 300000) || 300000);

loadEnvFile(path.join(ROOT_DIR, '.env'));
loadEnvFile(path.join(ROOT_DIR, '.env.local'));

const HOST = process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.PORT || 3000);
const ROOM_MAX_USERS = Math.max(2, Number(process.env.ROOM_MAX_USERS || 2) || 2);
const TURN_URLS = parseCsv(process.env.TURN_URLS);
const METERED_DOMAIN = String(process.env.METERED_DOMAIN || '').trim();
const METERED_API_KEY = String(process.env.METERED_API_KEY || '').trim();
const METERED_REGION = String(process.env.METERED_REGION || '').trim();
const staticIceServers = buildStaticIceServers();
const staticTurnConfigured = hasTurnServer(staticIceServers);
const configCache = {
  expiresAt: 0,
  appConfig: null,
};

const rooms = new Map();
const runtime = { protocol: 'http' };
const server = createServer((req, res) => {
  handleRequest(req, res).catch((error) => {
    console.error('请求处理失败:', error.message);

    if (!res.headersSent) {
      sendJson(res, 500, {
        error: 'Internal Server Error',
      });
      return;
    }

    res.end();
  });
}, runtime);
const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  let currentRoom = null;
  let userId = null;

  ws.on('message', (data) => {
    let message;

    try {
      message = JSON.parse(data);
    } catch (error) {
      sendToClient(ws, {
        type: 'error',
        message: '无法解析信令消息，请刷新后重试。',
      });
      return;
    }

    switch (message.type) {
      case 'join': {
        const requestedRoom = normalizeRoomName(message.room);
        const requestedUserId = normalizeUserId(message.userId);

        if (!requestedRoom) {
          sendToClient(ws, {
            type: 'error',
            message: '房间名不能为空。',
          });
          return;
        }

        if (currentRoom === requestedRoom) {
          sendToClient(ws, {
            type: 'room-info',
            users: rooms.get(currentRoom)?.size || 1,
          });
          return;
        }

        leaveRoom(ws, currentRoom, userId);

        if (!rooms.has(requestedRoom)) {
          rooms.set(requestedRoom, new Set());
        }

        const roomClients = rooms.get(requestedRoom);
        if (roomClients.size >= ROOM_MAX_USERS) {
          sendToClient(ws, {
            type: 'room-full',
            room: requestedRoom,
            maxUsers: ROOM_MAX_USERS,
          });
          console.warn(`[${requestedRoom}] 房间已满，拒绝用户 ${requestedUserId} 加入`);
          return;
        }

        currentRoom = requestedRoom;
        userId = requestedUserId;
        roomClients.add(ws);

        broadcast(currentRoom, ws, {
          type: 'user-joined',
          userId,
        });

        sendToClient(ws, {
          type: 'room-info',
          users: roomClients.size,
        });

        console.log(`[${currentRoom}] 用户 ${userId} 加入，当前 ${roomClients.size} 人`);
        break;
      }

      case 'offer':
      case 'answer':
      case 'ice-candidate': {
        if (!currentRoom) {
          sendToClient(ws, {
            type: 'error',
            message: '尚未加入房间，无法发送信令消息。',
          });
          return;
        }

        broadcast(currentRoom, ws, {
          ...message,
          userId,
        });
        break;
      }

      case 'chat': {
        if (!currentRoom) return;

        broadcast(currentRoom, ws, {
          type: 'chat',
          userId,
          text: String(message.text || ''),
        });
        break;
      }
    }
  });

  ws.on('close', () => {
    leaveRoom(ws, currentRoom, userId);
    currentRoom = null;
    userId = null;
  });

  ws.on('error', (error) => {
    console.error('WebSocket 连接异常:', error.message);
  });
});

server.listen(PORT, HOST, () => {
  const localUrl = `${runtime.protocol}://localhost:${PORT}`;
  console.log(`🚀 服务器运行在 ${localUrl}`);
  console.log(`🌐 监听地址 ${HOST}:${PORT}`);

  if (runtime.protocol === 'http') {
    console.log('ℹ️  本地开发可直接访问 HTTP；公网手机测试请通过 HTTPS 反向代理或隧道访问。');
  } else {
    console.log('🔒 已启用本地 HTTPS。');
  }

  if (hasMeteredConfig()) {
    console.log('🛰️  TURN 将通过 Metered REST API 动态下发。');
  } else if (staticTurnConfigured) {
    console.log('🛰️  已配置静态 TURN，适合公网测试。');
  } else {
    console.log('⚠️  TURN 未配置：公网跨运营商或复杂 NAT 场景下可能无法建立音视频连接。');
  }
});

async function handleRequest(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (url.pathname === '/health') {
    const appConfig = await getRuntimeAppConfig();
    return sendJson(res, 200, {
      ok: true,
      protocol: runtime.protocol,
      roomCount: rooms.size,
      roomMaxUsers: ROOM_MAX_USERS,
      turnConfigured: appConfig.turnConfigured,
      meteredConfigured: hasMeteredConfig(),
      timestamp: new Date().toISOString(),
    });
  }

  if (url.pathname === '/config') {
    const appConfig = await getRuntimeAppConfig();
    return sendJson(res, 200, appConfig);
  }

  const requestPath = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
  const resolvedPath = path.normalize(path.join(PUBLIC_DIR, requestPath));

  if (!isPathInsidePublicDir(resolvedPath)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  const ext = path.extname(resolvedPath).toLowerCase();
  const mimeTypes = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.ico': 'image/x-icon',
  };

  fs.readFile(resolvedPath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'text/plain; charset=utf-8' });
    res.end(content);
  });
}

function createServer(handler, runtimeState) {
  const httpsEnabled = String(process.env.HTTPS || '').toLowerCase() === 'true';

  if (!httpsEnabled) {
    runtimeState.protocol = 'http';
    return http.createServer(handler);
  }

  const keyPath = process.env.SSL_KEY_PATH;
  const certPath = process.env.SSL_CERT_PATH;

  if (!keyPath || !certPath) {
    throw new Error('启用 HTTPS 时必须同时设置 SSL_KEY_PATH 和 SSL_CERT_PATH。');
  }

  const serverOptions = {
    key: fs.readFileSync(path.resolve(ROOT_DIR, keyPath)),
    cert: fs.readFileSync(path.resolve(ROOT_DIR, certPath)),
  };

  if (process.env.SSL_CA_PATH) {
    serverOptions.ca = fs.readFileSync(path.resolve(ROOT_DIR, process.env.SSL_CA_PATH));
  }

  runtimeState.protocol = 'https';
  return https.createServer(serverOptions, handler);
}

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;

  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const separatorIndex = line.indexOf('=');
    if (separatorIndex === -1) continue;

    const key = line.slice(0, separatorIndex).trim();
    if (!key || process.env[key] !== undefined) continue;

    let value = line.slice(separatorIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith('\'') && value.endsWith('\''))
    ) {
      value = value.slice(1, -1);
    }

    process.env[key] = value;
  }
}

function parseCsv(value) {
  return String(value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function buildStaticIceServers() {
  const stunUrls = parseCsv(process.env.STUN_URLS);
  const iceServers = [];

  iceServers.push({
    urls: stunUrls.length > 0 ? stunUrls : DEFAULT_STUN_URLS,
  });

  if (TURN_URLS.length > 0) {
    const turnServer = {
      urls: TURN_URLS,
    };

    if (process.env.TURN_USERNAME) {
      turnServer.username = process.env.TURN_USERNAME;
    }

    if (process.env.TURN_CREDENTIAL) {
      turnServer.credential = process.env.TURN_CREDENTIAL;
    }

    iceServers.push(turnServer);
  }

  return iceServers;
}

async function getRuntimeAppConfig() {
  const now = Date.now();
  if (configCache.appConfig && configCache.expiresAt > now) {
    return configCache.appConfig;
  }

  const iceServers = await resolveIceServers();
  const appConfig = {
    roomMaxUsers: ROOM_MAX_USERS,
    iceServers,
    turnConfigured: hasTurnServer(iceServers),
    secureOriginRequired: true,
  };

  configCache.appConfig = appConfig;
  configCache.expiresAt = now + CONFIG_CACHE_TTL_MS;
  return appConfig;
}

async function resolveIceServers() {
  if (hasMeteredConfig()) {
    try {
      return await fetchMeteredIceServers();
    } catch (error) {
      console.error('Metered ICE 拉取失败，已回退到本地配置:', error.message);
    }
  }

  return staticIceServers;
}

async function fetchMeteredIceServers() {
  const apiUrl = new URL(`https://${METERED_DOMAIN}/api/v1/turn/credentials`);
  apiUrl.searchParams.set('apiKey', METERED_API_KEY);

  if (METERED_REGION) {
    apiUrl.searchParams.set('region', METERED_REGION);
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);

  try {
    const response = await fetch(apiUrl, {
      signal: controller.signal,
      headers: {
        accept: 'application/json',
      },
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const data = await response.json();
    const normalizedIceServers = normalizeIceServers(data);

    if (normalizedIceServers.length === 0) {
      throw new Error('Metered 未返回可用的 ICE Servers。');
    }

    return normalizedIceServers;
  } finally {
    clearTimeout(timeoutId);
  }
}

function normalizeIceServers(iceServers) {
  if (!Array.isArray(iceServers)) return [];

  return iceServers
    .filter((server) => server && server.urls)
    .map((server) => {
      const normalized = {
        urls: Array.isArray(server.urls) ? server.urls : String(server.urls),
      };

      if (server.username) {
        normalized.username = String(server.username);
      }

      if (server.credential) {
        normalized.credential = String(server.credential);
      }

      return normalized;
    });
}

function hasTurnServer(iceServers) {
  return iceServers.some((server) => {
    const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
    return urls.some((url) => String(url).startsWith('turn:') || String(url).startsWith('turns:'));
  });
}

function hasMeteredConfig() {
  return Boolean(METERED_DOMAIN && METERED_API_KEY);
}

function normalizeRoomName(value) {
  return String(value || '').trim().slice(0, 64);
}

function normalizeUserId(value) {
  const name = String(value || '').trim().slice(0, 32);
  return name || `用户${Math.floor(Math.random() * 1000)}`;
}

function isPathInsidePublicDir(filePath) {
  return filePath === PUBLIC_DIR || filePath.startsWith(PUBLIC_DIR + path.sep);
}

function leaveRoom(ws, roomName, currentUserId) {
  if (!roomName || !rooms.has(roomName)) return;

  const roomClients = rooms.get(roomName);
  if (!roomClients.delete(ws)) return;

  if (roomClients.size === 0) {
    rooms.delete(roomName);
  } else {
    broadcast(roomName, ws, {
      type: 'user-left',
      userId: currentUserId,
    });
  }

  console.log(`[${roomName}] 用户 ${currentUserId} 离开`);
}

function sendToClient(ws, payload) {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify(payload));
}

function broadcast(roomName, sender, message) {
  if (!rooms.has(roomName)) return;

  const data = JSON.stringify(message);
  for (const client of rooms.get(roomName)) {
    if (client !== sender && client.readyState === WebSocket.OPEN) {
      client.send(data);
    }
  }
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}
