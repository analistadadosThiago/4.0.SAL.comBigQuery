import { FieldRecord, MetricasPrincipais } from '../types';

export const BIGQUERY_LEITURAS_FIELDS = [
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

export interface BigQueryLeiturasFilters {
  fields?: readonly string[];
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

/**
 * Maps raw BigQuery record to normalized FieldRecord conforming to SAL business logic.
 * Preserves DATA strictly as dd/mm/aaaa text without converting to Date/Timestamp.
 */
export function mapBigQueryRecordToFieldRecord(raw: Record<string, any>): FieldRecord {
  const mesRaw = raw['MES'] ?? raw['MÊS'] ?? raw['Mes'] ?? raw['mes'] ?? '';
  const mes = String(mesRaw).trim();

  const anoRaw = raw['ANO'] ?? raw['Ano'] ?? raw['ano'];
  const ano = anoRaw !== undefined && anoRaw !== null && String(anoRaw).trim() !== ''
    ? (Number(anoRaw) || 0)
    : 0;

  // Preserve exact installation string with dots and dashes
  const instalacao = String(raw['INSTALACAO'] ?? raw['instalacao'] ?? raw['Instalacao'] ?? '').trim();
  const medidor = String(raw['MEDIDOR'] ?? raw['medidor'] ?? raw['Medidor'] ?? '').trim();
  const regRaw = raw['REG'] ?? raw['reg'] ?? '';
  const reg = regRaw !== undefined && regRaw !== null ? String(regRaw).trim() : '';

  // Razão (maps to rz with 2-digit padding when numeric)
  const razaoRaw = raw['RAZAO'] ?? raw['razao'] ?? raw['rz'] ?? '';
  const rzTrimmed = String(razaoRaw).trim();
  const rz = rzTrimmed
    ? (/^\d+$/.test(rzTrimmed) ? rzTrimmed.padStart(2, '0') : rzTrimmed)
    : '';

  const ul = String(raw['UL'] ?? raw['ul'] ?? '').trim();
  const rzUlRaw = raw['RZ_UL_LV'] ?? raw['rz_ul_lv'] ?? '';
  const rzUlDigits = String(rzUlRaw).replace(/\D/g, '');
  const rz_ul_lv = rzUlDigits
    ? Number(rzUlDigits)
    : (rz && ul ? (Number(`${rz}${ul}`) || 0) : 0);

  const foto = String(raw['FOTO'] ?? raw['foto'] ?? '').trim().toUpperCase();
  const tipo = String(raw['TIPO'] ?? raw['tipo'] ?? '').trim().toUpperCase();
  const matr = String(raw['MATR'] ?? raw['matr'] ?? '').trim();
  const nl = String(raw['NL'] ?? raw['nl'] ?? '0').trim();

  // Keep DATA strictly as text dd/mm/aaaa
  const dataOriginal = String(raw['DATA'] ?? raw['data'] ?? raw['data_original'] ?? '').trim();
  const horaOriginal = String(raw['HORA'] ?? raw['hora'] ?? raw['hora_original'] ?? '').trim();
  const endereco = String(raw['ENDERECO'] ?? raw['endereco'] ?? '').trim();

  const leituraVal = raw['LEITURA'] ?? raw['leitura'] ?? raw['l_atual'] ?? 0;
  const l_atual = Number(leituraVal) || 0;

  const consumoVal = raw['CONSUMO'] ?? raw['consumo'] ?? 0;
  const consumo = Number(consumoVal) || 0;

  const nosb_impedimento = String(raw['nosb_impedimento'] ?? raw['NOSB_IMPEDIMENTO'] ?? '').trim();
  const nosb_simulacao = String(raw['nosb_simulacao'] ?? raw['NOSB_SIMULACAO'] ?? '').trim();

  const digitacaoRaw = raw['digitacao'] ?? raw['DIGITACAO'];
  const digitacao = digitacaoRaw !== undefined && digitacaoRaw !== null && String(digitacaoRaw).trim() !== ''
    ? (Number(digitacaoRaw) || 0)
    : 0;

  const cna = String(raw['cna'] ?? raw['CNA'] ?? '').trim();
  const consistencia = String(raw['consistencia'] ?? raw['CONSISTENCIA'] ?? '').trim();
  const rawCiclo = raw['CICLO'] ?? raw['ciclo'];
  const ciclo = rawCiclo !== undefined && rawCiclo !== null ? String(rawCiclo) : '';

  return {
    Mes: mes,
    Ano: ano,
    instalacao,
    medidor,
    reg,
    rz,
    rz_ul_lv,
    ul,
    foto,
    tipo,
    matr,
    nl,
    data_original: dataOriginal,
    hora_original: horaOriginal,
    endereco,
    l_atual,
    consumo,
    nosb_impedimento,
    nosb_simulacao,
    digitacao,
    cna,
    consistencia,
    ciclo,
  };
}

function buildFilterSearchParams(filters: BigQueryLeiturasFilters = {}): URLSearchParams {
  const params = new URLSearchParams();

  if (filters.fields && filters.fields.length > 0) {
    params.set('fields', filters.fields.join(','));
  }
  if (typeof filters.limit === 'number') {
    params.set('limit', String(filters.limit));
  }
  if (typeof filters.offset === 'number') {
    params.set('offset', String(filters.offset));
  }
  if (filters.orderByData) {
    params.set('orderByData', filters.orderByData);
  }
  if (filters.search) params.set('search', filters.search);
  if (filters.instalacao) params.set('instalacao', filters.instalacao);
  if (filters.medidor) params.set('medidor', filters.medidor);
  if (filters.endereco) params.set('endereco', filters.endereco);
  if (filters.meses?.length) params.set('meses', filters.meses.join(','));
  if (filters.anos?.length) params.set('anos', filters.anos.join(','));
  if (filters.razoes?.length) params.set('razoes', filters.razoes.join(','));
  if (filters.matriculas?.length) params.set('matriculas', filters.matriculas.join(','));
  if (filters.ciclos?.length) params.set('ciclos', filters.ciclos.join(','));
  if (filters.tipos?.length) params.set('tipos', filters.tipos.join(','));
  if (filters.uls?.length) params.set('uls', filters.uls.join(','));
  if (filters.refresh) params.set('refresh', 'true');

  return params;
}

export async function fetchBigQueryCount(filters: BigQueryLeiturasFilters = {}): Promise<number> {
  const params = buildFilterSearchParams(filters);
  const query = params.toString();
  const res = await fetch(`/api/bigquery/count${query ? `?${query}` : ''}`);
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `Erro ${res.status} ao contar registros no BigQuery.`);
  }
  const data = await res.json();
  return Number(data.total ?? 0);
}

export async function fetchBigQueryDashboardMetrics(filters: {
  ano?: number | null;
  mes?: string | null;
  rz?: number | null;
} = {}): Promise<MetricasPrincipais | null> {
  const params = new URLSearchParams();
  if (filters.ano) params.set('ano', String(filters.ano));
  if (filters.mes) params.set('mes', filters.mes);
  if (filters.rz) params.set('rz', String(filters.rz));
  const query = params.toString();

  const res = await fetch(`/api/bigquery/dashboard-metrics${query ? `?${query}` : ''}`);
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `Erro ${res.status} ao consultar métricas no BigQuery.`);
  }
  const data = await res.json();
  return (data.metricas as MetricasPrincipais) ?? null;
}

/**
 * Fetches 100% of records from BigQuery via the backend API using explicit column
 * selection and LIMIT/OFFSET pagination so batches stream smoothly into the UI.
 */
export async function fetchBigQueryBaseLeitura(
  onProgress?: (loadedCount: number) => void,
  onBatchLoaded?: (newBatch: FieldRecord[], totalSoFar: number) => void,
  forceRefresh = false
): Promise<FieldRecord[]> {
  const PAGE_LIMIT = 20000;
  let offset = 0;
  let totalExpected: number | null = null;
  const allMappedRecords: FieldRecord[] = [];

  try {
    while (true) {
      const params = buildFilterSearchParams({
        fields: BIGQUERY_LEITURAS_FIELDS,
        limit: PAGE_LIMIT,
        offset,
        refresh: forceRefresh && offset === 0,
      });

      const res = await fetch(`/api/bigquery/leituras?${params.toString()}`, {
        headers: { Accept: 'application/json' },
      });

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || `Erro ${res.status} ao consultar API do BigQuery.`);
      }

      const payload = await res.json();
      const rows = Array.isArray(payload.rows) ? payload.rows : [];
      if (typeof payload.total === 'number') {
        totalExpected = payload.total;
      }

      if (rows.length === 0) {
        break;
      }

      const mappedBatch = rows.map(mapBigQueryRecordToFieldRecord);
      allMappedRecords.push(...mappedBatch);

      if (onBatchLoaded) {
        onBatchLoaded(mappedBatch, allMappedRecords.length);
      }
      if (onProgress) {
        onProgress(allMappedRecords.length);
      }

      offset += rows.length;

      if (totalExpected !== null && offset >= totalExpected) {
        break;
      }
      if (rows.length < PAGE_LIMIT) {
        break;
      }
    }

    return allMappedRecords;
  } catch (err: any) {
    console.error('Erro na conexão com BigQuery:', err);
    throw new Error(err?.message || 'Falha ao buscar dados no BigQuery.');
  }
}
