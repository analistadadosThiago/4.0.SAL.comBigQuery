import 'dotenv/config';
import path from 'node:path';
import express, { type Request, type Response, type NextFunction } from 'express';
import { createServer as createViteServer } from 'vite';
import {
  checkHealth,
  countLeituras,
  queryLeituras,
  getDashboardMetrics,
  type LeituraFilters,
} from './server/bigquery';

function parseStringList(value: unknown): string[] | undefined {
  if (typeof value !== 'string') return undefined;
  const items = value
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s.length <= 120);
  return items.length > 0 ? items : undefined;
}

function parseIntList(value: unknown): number[] | undefined {
  const list = parseStringList(value);
  if (!list) return undefined;
  const nums = list
    .map((s) => Number(s))
    .filter((n) => Number.isInteger(n) && Number.isFinite(n));
  return nums.length > 0 ? nums : undefined;
}

function parseOptionalInt(value: unknown): number | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && Number.isFinite(parsed) ? parsed : undefined;
}

function parseOptionalString(value: unknown, maxLen = 120): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

function parseFiltersFromQuery(q: Request['query']): LeituraFilters {
  const orderByRaw = typeof q.orderByData === 'string' ? q.orderByData.toLowerCase() : undefined;
  const orderByData = orderByRaw === 'asc' || orderByRaw === 'desc' ? orderByRaw : undefined;

  return {
    fields: parseStringList(q.fields),
    limit: parseOptionalInt(q.limit),
    offset: parseOptionalInt(q.offset),
    orderByData,
    search: parseOptionalString(q.search),
    instalacao: parseOptionalString(q.instalacao),
    medidor: parseOptionalString(q.medidor),
    endereco: parseOptionalString(q.endereco),
    meses: parseStringList(q.meses),
    anos: parseIntList(q.anos),
    razoes: parseIntList(q.razoes),
    matriculas: parseStringList(q.matriculas),
    ciclos: parseStringList(q.ciclos),
    tipos: parseStringList(q.tipos),
    uls: parseIntList(q.uls),
    refresh: q.refresh === 'true' || q.refresh === '1',
  };
}

function formatSafeError(err: unknown): string {
  const msg = err instanceof Error ? err.message : 'Erro interno ao consultar BigQuery.';
  // Ensure no credential content can ever leak in error messages
  if (msg.includes('PRIVATE KEY') || msg.includes('private_key')) {
    return 'Erro de autenticação no servidor BigQuery.';
  }
  return msg;
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  // Explicitly block any direct access to secrets or env files
  app.use((req: Request, res: Response, next: NextFunction) => {
    const normalizedPath = decodeURIComponent(req.path).toLowerCase();
    if (
      normalizedPath.includes('/.secrets') ||
      normalizedPath.includes('/.env') ||
      normalizedPath.includes('service-account')
    ) {
      res.status(403).json({ error: 'Acesso negado.' });
      return;
    }
    next();
  });

  app.get('/api/bigquery/health', async (_req: Request, res: Response) => {
    try {
      const result = await checkHealth();
      res.json(result);
    } catch (err) {
      res.status(500).json({ ok: false, error: formatSafeError(err) });
    }
  });

  app.get('/api/bigquery/count', async (req: Request, res: Response) => {
    try {
      const filters = parseFiltersFromQuery(req.query);
      const result = await countLeituras(filters);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: formatSafeError(err) });
    }
  });

  app.get('/api/bigquery/leituras', async (req: Request, res: Response) => {
    try {
      const filters = parseFiltersFromQuery(req.query);
      const result = await queryLeituras(filters);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: formatSafeError(err) });
    }
  });

  app.get('/api/bigquery/dashboard-metrics', async (req: Request, res: Response) => {
    try {
      const ano = parseOptionalInt(req.query.ano) ?? null;
      const mes = parseOptionalString(req.query.mes) ?? null;
      const rz = parseOptionalInt(req.query.rz) ?? null;
      const result = await getDashboardMetrics({ ano, mes, rz });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: formatSafeError(err) });
    }
  });

  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir, { dotfiles: 'ignore' }));
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method !== 'GET' || req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`SAL server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', formatSafeError(err));
  process.exit(1);
});
