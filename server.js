const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

// 简单的静态文件服务器
const server = http.createServer((req, res) => {
  let filePath = req.url === '/' ? '/index.html' : req.url;
  filePath = path.join(__dirname, 'public', filePath);

  const ext = path.extname(filePath);
  const mimeTypes = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
  };

  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'text/plain' });
    res.end(content);
  });
});

// WebSocket 信令服务器
const wss = new WebSocketServer({ server });

// 房间管理
const rooms = new Map();

wss.on('connection', (ws) => {
  let currentRoom = null;
  let userId = null;

  ws.on('message', (data) => {
    const message = JSON.parse(data);

    switch (message.type) {
      case 'join': {
        currentRoom = message.room;
        userId = message.userId;

        if (!rooms.has(currentRoom)) {
          rooms.set(currentRoom, new Set());
        }
        rooms.get(currentRoom).add(ws);

        // 通知房间内其他人有新用户加入
        broadcast(currentRoom, ws, {
          type: 'user-joined',
          userId,
        });

        // 告诉新用户房间里已有的人数
        const roomSize = rooms.get(currentRoom).size;
        ws.send(JSON.stringify({
          type: 'room-info',
          users: roomSize,
        }));

        console.log(`[${currentRoom}] 用户 ${userId} 加入，当前 ${roomSize} 人`);
        break;
      }

      case 'offer':
      case 'answer':
      case 'ice-candidate': {
        // 转发信令消息给房间内其他人
        broadcast(currentRoom, ws, {
          ...message,
          userId,
        });
        break;
      }

      case 'chat': {
        // 转发聊天消息
        broadcast(currentRoom, ws, {
          type: 'chat',
          userId,
          text: message.text,
        });
        break;
      }
    }
  });

  ws.on('close', () => {
    if (currentRoom && rooms.has(currentRoom)) {
      rooms.get(currentRoom).delete(ws);
      if (rooms.get(currentRoom).size === 0) {
        rooms.delete(currentRoom);
      } else {
        broadcast(currentRoom, ws, {
          type: 'user-left',
          userId,
        });
      }
      console.log(`[${currentRoom}] 用户 ${userId} 离开`);
    }
  });
});

function broadcast(room, sender, message) {
  if (!rooms.has(room)) return;
  const data = JSON.stringify(message);
  for (const client of rooms.get(room)) {
    if (client !== sender && client.readyState === 1) {
      client.send(data);
    }
  }
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`🚀 服务器运行在 http://localhost:${PORT}`);
  console.log(`   打开两个浏览器标签页，加入同一个房间即可测试`);
});
