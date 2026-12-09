import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
// @ts-ignore
import { WebSocketServer, WebSocket } from 'ws';
import { createApiApp } from './serverApp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

interface RoomClientSubscription {
  ws: WebSocket;
  roomId: 'room-10' | 'room-20';
  initData: string;
  tgSession: string;
  clientId: string;
}

interface RoomHub {
  tick: () => boolean;
  subscribe: (listener: (roomId: string, now: number) => void) => () => void;
  getRoomDetailForSession: (
    roomId: 'room-10' | 'room-20',
    session: { initData?: string; tgSession?: string; clientId?: string }
  ) => unknown;
}

async function startServer() {
  const app = createApiApp();
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  const clients = new Set<RoomClientSubscription>();
  const roomHub = app.locals.roomHub as RoomHub | undefined;

  const sendRoomToClient = (sub: RoomClientSubscription) => {
    if (!roomHub || sub.ws.readyState !== WebSocket.OPEN) return;
    try {
      const detail = roomHub.getRoomDetailForSession(sub.roomId, {
        initData: sub.initData,
        tgSession: sub.tgSession,
        clientId: sub.clientId,
      });
      sub.ws.send(JSON.stringify({ type: 'room:state', detail }));
    } catch {
      // ignore closed/stale socket errors
    }
  };

  if (roomHub) {
    roomHub.subscribe((roomId) => {
      for (const sub of clients) {
        if (sub.roomId === roomId) {
          sendRoomToClient(sub);
        }
      }
    });

    const roomTimer = setInterval(() => {
      roomHub.tick();
    }, 250);
    roomTimer.unref?.();
  }

  server.on('upgrade', (req: http.IncomingMessage, socket, head) => {
    try {
      const parsed = new URL(req.url || '/', 'http://localhost');
      if (parsed.pathname !== '/ws') {
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
        wss.emit('connection', ws, req);
      });
    } catch {
      socket.destroy();
    }
  });

  wss.on('connection', (ws: WebSocket, req: http.IncomingMessage) => {
    let sub: RoomClientSubscription | null = null;
    try {
      const parsed = new URL(req.url || '/', 'http://localhost');
      const rawRoom = parsed.searchParams.get('roomId');
      const clientId = parsed.searchParams.get('clientId') || '';
      if (
        rawRoom === 'room-10' ||
        rawRoom === 'room-20'
      ) {
        sub = {
          ws,
          roomId: rawRoom,
          initData: '',
          tgSession: '',
          clientId,
        };
        clients.add(sub);
      }
    } catch {
      // wait for subscribe message
    }

    ws.on('message', (raw: Buffer) => {
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          roomId?: string;
          initData?: string;
          tgSession?: string;
          clientId?: string;
        };
        if (
          msg.type === 'subscribe' &&
          (msg.roomId === 'room-10' ||
            msg.roomId === 'room-20')
        ) {
          if (sub) {
            clients.delete(sub);
          }
          sub = {
            ws,
            roomId: msg.roomId,
            initData: typeof msg.initData === 'string' ? msg.initData : '',
            tgSession: typeof msg.tgSession === 'string' ? msg.tgSession : '',
            clientId: typeof msg.clientId === 'string' ? msg.clientId : '',
          };
          clients.add(sub);
          sendRoomToClient(sub);
        }
      } catch {
        // ignore malformed client messages
      }
    });

    ws.on('close', () => {
      if (sub) {
        clients.delete(sub);
        sub = null;
      }
    });
  });

  // Vite development middleware or static production serving
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  const PORT = Number(process.env.PORT) || 3000;
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Shega Bingo server running on port ${PORT}.`);
  });
}

startServer();
