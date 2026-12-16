import express from 'express';

export function createApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb', strict: true }));
  app.get('/healthz', (_request, response) => {
    response.status(200).json({ data: { status: 'ok' } });
  });
  return app;
}
