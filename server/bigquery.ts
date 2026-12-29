import fs from 'node:fs';
import path from 'node:path';
import { BigQuery, type Query } from '@google-cloud/bigquery';
import { EXACT_IMPEDIMENTO_CODES } from '../types';

export const BIGQUERY_PROJECT_ID = process.env.BIGQUERY_PROJECT_ID || 'sistema-sat-513910';
export const BIGQUERY_DATASET = process.env.BIGQUERY_DATASET || 'leituraSAL';
export const BIGQUERY_TABLE = process.env.BIGQUERY_TABLE || 'dados_leituras';
export const BIGQUERY_LOCATION = process.env.BIGQUERY_LOCATION || 'southamerica-east1';
export const BIGQUERY_TABLE_FQN = `\`${BIGQUERY_PROJECT_ID}.${BIGQUERY_DATASET}.${BIGQUERY_TABLE}\``;

export const ALLOWED_COLUMNS = [
  'MES',
  'ANO',
  'INSTALACAO',
  'MEDIDOR',
  'REG',
  'RAZAO',
  'RZ_UL_LV',
  'UL',
  'FOTO',
  'TIPO',
  'MATR',
  'NL',
  'DATA',
  'HORA',
  'ENDERECO',
  'LEITURA',
  'CONSUMO',
  'nosb_impedimento',
  'nosb_simulacao',
  'digitacao',
  'cna',
  'consistencia',
  'CICLO',
] as const;

export type AllowedColumn = (typeof ALLOWED_COLUMNS)[number];
const ALLOWED_COLUMNS_SET = new Set<string>(ALLOWED_COLUMNS);
const EXACT_CODES_SET = new Set<string>(EXACT_IMPEDIMENTO_CODES);

export interface LeituraRow {
  [key: string]: string | number | null | undefined;
}

export interface LeituraFilters {
  fields?: string[];
  limit?: number;
  offset?: number;
  orderByData?: 'asc' | 'desc';
  search?: string;
  instalacao?: string;
  medidor?: string;
  endereco?: string;
  meses?: string[];
  anos?: number[];
  razoes?: number[];
  matriculas?: string[];
  ciclos?: string[];
  tipos?: string[];
  uls?: number[];
  refresh?: boolean;
}

export type QueryExecutionMode = 'sql' | 'tabledata';

const DEFAULT_CREDENTIAL_FILE = path.resolve(process.cwd(), '.secrets', 'bigquery-service-account.json');
const CACHE_TTL_MS = 5 * 60 * 1000;
const TABLEDATA_PAGE_SIZE = 10000;

let cachedClient: BigQuery | null = null;
let cachedMode: QueryExecutionMode | null = null;
let tableCache: { rows: LeituraRow[]; loadedAt: number; total: number } | null = null;
let inflightCacheLoad: Promise<{ rows: LeituraRow[]; loadedAt: number; total: number }> | null = null;

function resolveCredentials(): Record<string, unknown> {
  const inlineJson = process.env.BIGQUERY_CREDENTIALS_JSON?.trim();
  if (inlineJson) {
    return JSON.parse(inlineJson) as Record<string, unknown>;
  }

  const envPath = process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
  if (envPath) {
    const resolvedEnvPath = path.resolve(envPath);
    return JSON.parse(fs.readFileSync(resolvedEnvPath, 'utf8')) as Record<string, unknown>;
  }

  if (fs.existsSync(DEFAULT_CREDENTIAL_FILE)) {
    return JSON.parse(fs.readFileSync(DEFAULT_CREDENTIAL_FILE, 'utf8')) as Record<string, unknown>;
  }

  throw new Error('Credenciais do BigQuery não configuradas no servidor.');
}

function getBigQueryClient(): BigQuery {
  if (cachedClient) return cachedClient;
  const credentials = resolveCredentials();
  cachedClient = new BigQuery({
    projectId: BIGQUERY_PROJECT_ID,
    credentials,
    location: BIGQUERY_LOCATION,
  });
  return cachedClient;
}

export function sanitizeColumns(fields?: string[]): AllowedColumn[] {
  if (!fields || fields.length === 0) {
    return [...ALLOWED_COLUMNS];
  }
  const unique = new Set<AllowedColumn>();
  for (const field of fields) {
    const trimmed = field.trim();
    if (ALLOWED_COLUMNS_SET.has(trimmed)) {
      unique.add(trimmed as AllowedColumn);
    }
  }
  return unique.size > 0 ? Array.from(unique) : [...ALLOWED_COLUMNS];
}

function isJobsCreateAccessDenied(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return (
    message.includes('bigquery.jobs.create') ||
    message.includes('does not have bigquery.jobs.create permission')
  );
}

/**
 * Parses a dd/mm/aaaa date string strictly for sorting without modifying the displayed value.
 */
function parseBrDateToSortableKey(dateStr: unknown): number | null {
  if (typeof dateStr !== 'string') return null;
  const match = dateStr.trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  if (!day || !month || !year) return null;
  return year * 10000 + month * 100 + day;
}

function projectRow(row: LeituraRow, columns: AllowedColumn[]): LeituraRow {
  const projected: LeituraRow = {};
  for (const col of columns) {
    projected[col] = row[col] ?? null;
  }
  return projected;
}

/**
 * Builds parameterized SQL WHERE clause, params, and BigQuery parameter types.
 */
function buildSqlWhereClause(filters: LeituraFilters): {
  whereSql: string;
  params: Record<string, unknown>;
  types: Record<string, string | string[]>;
} {
  const clauses: string[] = [];
  const params: Record<string, unknown> = {};
  const types: Record<string, string | string[]> = {};

  if (filters.search) {
    clauses.push(
      `(UPPER(COALESCE(INSTALACAO, '')) LIKE CONCAT('%', UPPER(@search), '%') ` +
      `OR UPPER(COALESCE(MEDIDOR, '')) LIKE CONCAT('%', UPPER(@search), '%') ` +
      `OR UPPER(COALESCE(ENDERECO, '')) LIKE CONCAT('%', UPPER(@search), '%') ` +
      `OR UPPER(COALESCE(MATR, '')) LIKE CONCAT('%', UPPER(@search), '%'))`
    );
    params.search = filters.search;
    types.search = 'STRING';
  }

  if (filters.instalacao) {
    clauses.push(`UPPER(COALESCE(INSTALACAO, '')) LIKE CONCAT('%', UPPER(@instalacao), '%')`);
    params.instalacao = filters.instalacao;
    types.instalacao = 'STRING';
  }

  if (filters.medidor) {
    clauses.push(`UPPER(COALESCE(MEDIDOR, '')) LIKE CONCAT('%', UPPER(@medidor), '%')`);
    params.medidor = filters.medidor;
    types.medidor = 'STRING';
  }

  if (filters.endereco) {
    clauses.push(`UPPER(COALESCE(ENDERECO, '')) LIKE CONCAT('%', UPPER(@endereco), '%')`);
    params.endereco = filters.endereco;
    types.endereco = 'STRING';
  }

  if (filters.meses && filters.meses.length > 0) {
    clauses.push(`UPPER(TRIM(COALESCE(MES, ''))) IN UNNEST(@meses)`);
    params.meses = filters.meses.map((m) => m.trim().toUpperCase());
    types.meses = ['STRING'];
  }

  if (filters.anos && filters.anos.length > 0) {
    clauses.push(`ANO IN UNNEST(@anos)`);
    params.anos = filters.anos;
    types.anos = ['INT64'];
  }

  if (filters.razoes && filters.razoes.length > 0) {
    clauses.push(`RAZAO IN UNNEST(@razoes)`);
    params.razoes = filters.razoes;
    types.razoes = ['INT64'];
  }

  if (filters.matriculas && filters.matriculas.length > 0) {
    clauses.push(`TRIM(COALESCE(MATR, '')) IN UNNEST(@matriculas)`);
    params.matriculas = filters.matriculas.map((m) => m.trim());
    types.matriculas = ['STRING'];
  }

  if (filters.ciclos && filters.ciclos.length > 0) {
    clauses.push(`TRIM(COALESCE(CICLO, '')) IN UNNEST(@ciclos)`);
    params.ciclos = filters.ciclos.map((c) => c.trim());
    types.ciclos = ['STRING'];
  }

  if (filters.tipos && filters.tipos.length > 0) {
    clauses.push(`UPPER(TRIM(COALESCE(TIPO, ''))) IN UNNEST(@tipos)`);
    params.tipos = filters.tipos.map((t) => t.trim().toUpperCase());
    types.tipos = ['STRING'];
  }

  if (filters.uls && filters.uls.length > 0) {
    clauses.push(`UL IN UNNEST(@uls)`);
    params.uls = filters.uls;
    types.uls = ['INT64'];
  }

  return {
    whereSql: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
    types,
  };
}

function rowMatchesFilters(row: LeituraRow, filters: LeituraFilters): boolean {
  const str = (v: unknown) => String(v ?? '').trim();
  const up = (v: unknown) => str(v).toUpperCase();

  if (filters.search) {
    const q = filters.search.toUpperCase();
    const hit =
      up(row.INSTALACAO).includes(q) ||
      up(row.MEDIDOR).includes(q) ||
      up(row.ENDERECO).includes(q) ||
      up(row.MATR).includes(q);
    if (!hit) return false;
  }

  if (filters.instalacao && !up(row.INSTALACAO).includes(filters.instalacao.toUpperCase())) {
    return false;
  }
  if (filters.medidor && !up(row.MEDIDOR).includes(filters.medidor.toUpperCase())) {
    return false;
  }
  if (filters.endereco && !up(row.ENDERECO).includes(filters.endereco.toUpperCase())) {
    return false;
  }

  if (filters.meses && filters.meses.length > 0) {
    const set = new Set(filters.meses.map((m) => m.trim().toUpperCase()));
    if (!set.has(up(row.MES))) return false;
  }
  if (filters.anos && filters.anos.length > 0) {
    const set = new Set(filters.anos);
    if (!set.has(Number(row.ANO))) return false;
  }
  if (filters.razoes && filters.razoes.length > 0) {
    const set = new Set(filters.razoes);
    if (!set.has(Number(row.RAZAO))) return false;
  }
  if (filters.matriculas && filters.matriculas.length > 0) {
    const set = new Set(filters.matriculas.map((m) => m.trim()));
    if (!set.has(str(row.MATR))) return false;
  }
  if (filters.ciclos && filters.ciclos.length > 0) {
    const set = new Set(filters.ciclos.map((c) => c.trim()));
    if (!set.has(str(row.CICLO))) return false;
  }
  if (filters.tipos && filters.tipos.length > 0) {
    const set = new Set(filters.tipos.map((t) => t.trim().toUpperCase()));
    if (!set.has(up(row.TIPO))) return false;
  }
  if (filters.uls && filters.uls.length > 0) {
    const set = new Set(filters.uls);
    if (!set.has(Number(row.UL))) return false;
  }

  return true;
}

async function runParameterizedSql(
  query: string,
  params: Record<string, unknown>,
  types?: Record<string, string | string[]>
): Promise<LeituraRow[]> {
  const bq = getBigQueryClient();
  const options: Query = {
    query,
    params,
    location: BIGQUERY_LOCATION,
    ...(types && Object.keys(types).length > 0 ? { types } : {}),
  };
  const [rows] = await bq.query(options);
  cachedMode = 'sql';
  return rows as LeituraRow[];
}

/**
 * Fallback reader using BigQuery tabledata.list API when the service account lacks
 * project-level bigquery.jobs.create permission but has table data read access.
 */
async function loadTableCache(forceRefresh = false): Promise<{
  rows: LeituraRow[];
  loadedAt: number;
  total: number;
}> {
  const now = Date.now();
  if (!forceRefresh && tableCache && now - tableCache.loadedAt < CACHE_TTL_MS) {
    return tableCache;
  }
  if (!forceRefresh && inflightCacheLoad) {
    return inflightCacheLoad;
  }

  inflightCacheLoad = (async () => {
    const bq = getBigQueryClient();
    const table = bq.dataset(BIGQUERY_DATASET, { location: BIGQUERY_LOCATION }).table(BIGQUERY_TABLE);
    const [meta] = await table.getMetadata();
    const metaRows = Number(meta.numRows ?? 0);
    const selectedFields = ALLOWED_COLUMNS.join(',');

    let allRows: LeituraRow[] = [];

    if (metaRows > 0) {
      const startIndices: number[] = [];
      for (let idx = 0; idx < metaRows; idx += TABLEDATA_PAGE_SIZE) {
        startIndices.push(idx);
      }

      const batches = await Promise.all(
        startIndices.map(async (startIndex) => {
          const [rows] = await table.getRows({
            startIndex: String(startIndex),
            maxResults: TABLEDATA_PAGE_SIZE,
            selectedFields,
            autoPaginate: false,
          });
          return rows as LeituraRow[];
        })
      );

      allRows = batches.flat();

      // Check for any newly streamed rows beyond metadata.numRows
      if (batches.length > 0 && batches[batches.length - 1].length === TABLEDATA_PAGE_SIZE) {
        let extraStart = metaRows;
        while (true) {
          const [extraRows] = await table.getRows({
            startIndex: String(extraStart),
            maxResults: TABLEDATA_PAGE_SIZE,
            selectedFields,
            autoPaginate: false,
          });
          if (!extraRows || extraRows.length === 0) break;
          allRows.push(...(extraRows as LeituraRow[]));
          if (extraRows.length < TABLEDATA_PAGE_SIZE) break;
          extraStart += extraRows.length;
        }
      }
    } else {
      let pageToken: string | undefined;
      do {
        const [rows, nextQuery] = await table.getRows({
          maxResults: TABLEDATA_PAGE_SIZE,
          selectedFields,
          autoPaginate: false,
          ...(pageToken ? { pageToken } : {}),
        });
        allRows.push(...(rows as LeituraRow[]));
        pageToken = nextQuery?.pageToken;
      } while (pageToken);
    }

    const result = { rows: allRows, loadedAt: Date.now(), total: allRows.length };
    tableCache = result;
    cachedMode = 'tabledata';
    return result;
  })();

  try {
    return await inflightCacheLoad;
  } finally {
    inflightCacheLoad = null;
  }
}

export async function countLeituras(filters: LeituraFilters = {}): Promise<{
  total: number;
  mode: QueryExecutionMode;
}> {
  if (cachedMode !== 'tabledata') {
    try {
      const { whereSql, params, types } = buildSqlWhereClause(filters);
      const query = `SELECT COUNT(*) AS total FROM ${BIGQUERY_TABLE_FQN} ${whereSql}`;
      const rows = await runParameterizedSql(query, params, types);
      const total = Number(rows[0]?.total ?? 0);
      return { total, mode: 'sql' };
    } catch (err) {
      if (!isJobsCreateAccessDenied(err)) throw err;
      cachedMode = 'tabledata';
    }
  }

  const hasFilters = Boolean(
    filters.search ||
    filters.instalacao ||
    filters.medidor ||
    filters.endereco ||
    filters.meses?.length ||
    filters.anos?.length ||
    filters.razoes?.length ||
    filters.matriculas?.length ||
    filters.ciclos?.length ||
    filters.tipos?.length ||
    filters.uls?.length
  );

  if (!hasFilters && !filters.refresh) {
    if (tableCache && Date.now() - tableCache.loadedAt < CACHE_TTL_MS) {
      return { total: tableCache.total, mode: 'tabledata' };
    }
    const bq = getBigQueryClient();
    const table = bq.dataset(BIGQUERY_DATASET, { location: BIGQUERY_LOCATION }).table(BIGQUERY_TABLE);
    const [meta] = await table.getMetadata();
    return { total: Number(meta.numRows ?? 0), mode: 'tabledata' };
  }

  const cache = await loadTableCache(Boolean(filters.refresh));
  const total = hasFilters ? cache.rows.filter((r) => rowMatchesFilters(r, filters)).length : cache.total;
  return { total, mode: 'tabledata' };
}

export async function queryLeituras(filters: LeituraFilters = {}): Promise<{
  rows: LeituraRow[];
  total: number;
  limit: number;
  offset: number;
  mode: QueryExecutionMode;
}> {
  const columns = sanitizeColumns(filters.fields);
  const limit = Math.min(Math.max(Math.floor(filters.limit ?? 10000), 1), 100000);
  const offset = Math.max(Math.floor(filters.offset ?? 0), 0);
  const orderByData = filters.orderByData === 'asc' || filters.orderByData === 'desc'
    ? filters.orderByData
    : undefined;

  if (cachedMode !== 'tabledata') {
    try {
      const { whereSql, params, types } = buildSqlWhereClause(filters);
      const countQuery = `SELECT COUNT(*) AS total FROM ${BIGQUERY_TABLE_FQN} ${whereSql}`;
      const orderSql = orderByData
        ? `ORDER BY SAFE.PARSE_DATE('%d/%m/%Y', DATA) ${orderByData.toUpperCase()}`
        : `ORDER BY INSTALACAO ASC, MEDIDOR ASC, REG ASC, ANO ASC, MES ASC, RAZAO ASC`;
      const dataQuery =
        `SELECT ${columns.join(', ')} FROM ${BIGQUERY_TABLE_FQN} ` +
        `${whereSql} ${orderSql} LIMIT @limit OFFSET @offset`;

      const [countRows, dataRows] = await Promise.all([
        runParameterizedSql(countQuery, params, types),
        runParameterizedSql(
          dataQuery,
          { ...params, limit, offset },
          { ...types, limit: 'INT64', offset: 'INT64' }
        ),
      ]);

      const total = Number(countRows[0]?.total ?? dataRows.length);
      return { rows: dataRows, total, limit, offset, mode: 'sql' };
    } catch (err) {
      if (!isJobsCreateAccessDenied(err)) throw err;
      cachedMode = 'tabledata';
    }
  }

  const cache = await loadTableCache(Boolean(filters.refresh));
  const hasFilters = Boolean(
    filters.search ||
    filters.instalacao ||
    filters.medidor ||
    filters.endereco ||
    filters.meses?.length ||
    filters.anos?.length ||
    filters.razoes?.length ||
    filters.matriculas?.length ||
    filters.ciclos?.length ||
    filters.tipos?.length ||
    filters.uls?.length
  );

  let matched = hasFilters ? cache.rows.filter((r) => rowMatchesFilters(r, filters)) : cache.rows;
  if (orderByData) {
    const dir = orderByData === 'asc' ? 1 : -1;
    matched = [...matched].sort((a, b) => {
      const da = parseBrDateToSortableKey(a.DATA);
      const db = parseBrDateToSortableKey(b.DATA);
      if (da === null && db === null) return 0;
      if (da === null) return 1;
      if (db === null) return -1;
      return (da - db) * dir;
    });
  }

  const total = matched.length;
  const page = matched.slice(offset, offset + limit).map((row) => projectRow(row, columns));
  return { rows: page, total, limit, offset, mode: 'tabledata' };
}

export async function getDashboardMetrics(filters: {
  ano?: number | null;
  mes?: string | null;
  rz?: number | null;
} = {}): Promise<{
  metricas: {
    total_leituras: number;
    nao_realizadas: number;
    realizadas: number;
    perc_impedimentos: number;
  };
  mode: QueryExecutionMode;
}> {
  const queryFilters: LeituraFilters = {
    fields: ['NL', 'ANO', 'MES', 'RAZAO'],
    ...(filters.ano ? { anos: [filters.ano] } : {}),
    ...(filters.mes ? { meses: [filters.mes] } : {}),
    ...(filters.rz ? { razoes: [filters.rz] } : {}),
  };

  if (cachedMode !== 'tabledata') {
    try {
      const { whereSql, params, types } = buildSqlWhereClause(queryFilters);
      const query =
        `SELECT COUNT(*) AS total_leituras, ` +
        `COUNTIF(CAST(NL AS STRING) IN UNNEST(@impedimentos)) AS nao_realizadas ` +
        `FROM ${BIGQUERY_TABLE_FQN} ${whereSql}`;
      const rows = await runParameterizedSql(
        query,
        { ...params, impedimentos: EXACT_IMPEDIMENTO_CODES },
        { ...types, impedimentos: ['STRING'] }
      );
      const total = Number(rows[0]?.total_leituras ?? 0);
      const naoRealizadas = Number(rows[0]?.nao_realizadas ?? 0);
      const realizadas = Math.max(0, total - naoRealizadas);
      const perc = total > 0 ? Number(((naoRealizadas / total) * 100).toFixed(2)) : 0;
      return {
        metricas: {
          total_leituras: total,
          nao_realizadas: naoRealizadas,
          realizadas,
          perc_impedimentos: perc,
        },
        mode: 'sql',
      };
    } catch (err) {
      if (!isJobsCreateAccessDenied(err)) throw err;
      cachedMode = 'tabledata';
    }
  }

  const cache = await loadTableCache(false);
  const matched = cache.rows.filter((r) => rowMatchesFilters(r, queryFilters));
  const total = matched.length;
  let naoRealizadas = 0;
  for (const row of matched) {
    if (EXACT_CODES_SET.has(String(row.NL ?? '').trim())) {
      naoRealizadas += 1;
    }
  }
  const realizadas = Math.max(0, total - naoRealizadas);
  const perc = total > 0 ? Number(((naoRealizadas / total) * 100).toFixed(2)) : 0;
  return {
    metricas: {
      total_leituras: total,
      nao_realizadas: naoRealizadas,
      realizadas,
      perc_impedimentos: perc,
    },
    mode: 'tabledata',
  };
}

export async function checkHealth(): Promise<{
  ok: true;
  total: number;
  mode: QueryExecutionMode;
  projectId: string;
  dataset: string;
  table: string;
  location: string;
}> {
  const { total, mode } = await countLeituras();
  return {
    ok: true,
    total,
    mode,
    projectId: BIGQUERY_PROJECT_ID,
    dataset: BIGQUERY_DATASET,
    table: BIGQUERY_TABLE,
    location: BIGQUERY_LOCATION,
  };
}
