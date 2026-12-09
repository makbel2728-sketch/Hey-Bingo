import { createApiApp } from '../serverApp';

const app = createApiApp();

function setCorsHeaders(req: any, res: any) {
  const origin = req?.headers?.origin || '*';
  res.setHeader('Access-Control-Allow-Origin', origin);
  if (origin !== '*') {
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, x-client-id, x-telegram-init-data, x-telegram-session, x-wallet-token, x-telegram-bot-api-secret-token'
  );
}

export default function handler(req: any, res: any) {
  setCorsHeaders(req, res);
  if (req?.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  try {
    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    const route = parsedUrl.searchParams.get('__route');
    if (route) {
      parsedUrl.searchParams.delete('__route');
      const qs = parsedUrl.searchParams.toString();
      req.url = qs ? `${route}?${qs}` : route;
    }
  } catch {
    // keep original req.url if URL parsing fails
  }

  try {
    return app(req, res);
  } catch (err) {
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          error: err instanceof Error ? err.message : 'Temporary server error. Please retry.',
        })
      );
    }
  }
}
