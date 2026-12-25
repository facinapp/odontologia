/** Cliente HTTP mínimo do facin odontologia (fetch + JSON). */

const TOKEN_KEY = "facin_token";
const TENANT_KEY = "facin_tenant";

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string | null, tenant?: string): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
    if (tenant) localStorage.setItem(TENANT_KEY, tenant);
    if (!token && tenant === undefined) localStorage.removeItem(TENANT_KEY);
  } catch { /* sem storage — segue sem sessão */ }
}

export function getTenant(): string | null {
  try {
    return localStorage.getItem(TENANT_KEY);
  } catch {
    return null;
  }
}

export class ApiError extends Error {
  status: number;
  data: unknown;
  constructor(message: string, status: number, data: unknown) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

/** 402: recurso do plano pago ou limite do mês. */
export function isPlanoBloqueio(e: unknown): boolean {
  return e instanceof ApiError && e.status === 402;
}

export type EstadoPlano = "pago" | "livre" | "aviso" | "carencia" | "pausado";

export interface SituacaoPlano {
  plano: "gratis" | "pago";
  ativado_em: string;
  origem: string;
  mes: string;
  uso: number;
  teto: number | null;
  ilimitado: boolean;
  aviso_em: number | null;
  estado: EstadoPlano;
  carencia_inicio: string | null;
  carencia_ate: string | null;
  pode_criar_consulta: boolean;
  marca_facin: boolean;
  usuarios_inclusos: number | null;
  recursos: Record<string, boolean>;
  recursos_pagos: Record<string, string>;
  carencia_horas: number;
  marca_atribuicao: string;
  proposta: {
    aviso: string;
    planoPagoMensal: number;
    planoPagoMensalNoAnual: number;
    addOns: Array<{ id: string; nome: string; preco: number; periodo: string }>;
  };
}

export async function api<T>(method: string, path: string, body?: unknown, opts?: { timeoutMs?: number }): Promise<T> {
  const token = getToken();
  const tenant = getTenant();
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (tenant) headers["x-facin-tenant"] = tenant;
  const timeoutMs = opts?.timeoutMs ?? 12_000;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError((data as { error?: string }).error || `Erro ${res.status}`, res.status, data);
    }
    return data as T;
  } catch (e) {
    if ((e as Error).name === "AbortError") {
      throw new Error("A requisição demorou demais. Tente de novo.");
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** Baixa um arquivo de uma rota do dono (com o token) e oferece para salvar. */
export async function baixarArquivo(path: string, nomeArquivo: string): Promise<void> {
  const token = getToken();
  const tenant = getTenant();
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (tenant) headers["x-facin-tenant"] = tenant;
  const res = await fetch(path, { headers });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError((data as { error?: string }).error || `Erro ${res.status}`, res.status, data);
  }
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = nomeArquivo;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface Procedimento {
  id: number;
  name: string;
  description: string;
  duration: number;
  price: number;
  color: string;
  category: string;
  exige_sinal: number;
}

export interface Dentista {
  id: number;
  name: string;
  title: string;
  cro: string;
  color?: string;
  comissao_percent?: number;
}

export interface Paciente {
  id: number;
  numero: number;
  name: string;
  email: string;
  phone: string;
  alergias?: string;
  observacoes?: string;
  nao_receber_whatsapp?: number;
}

export interface Pacote {
  id: number;
  nome: string;
  sessoes_inclusas: number;
  preco: number;
  validade_dias: number;
  ativo: number;
}

export interface Agendamento {
  id: number;
  identifier: string;
  paciente_id: number;
  procedimento_id: number;
  dentista_id: number;
  scheduled_date: string;
  start_time: string;
  end_time: string;
  status: string;
  origem: string;
  observacoes: string;
  termo_aceito: number;
  total: number;
  forma_pagamento: string;
  comissao_valor: number;
  credito_origem: string;
  sinal_valor: number;
  sinal_status: string;
  paciente_name?: string;
  paciente_phone?: string;
  procedimento_name?: string;
  dentista_name?: string;
}

export interface ProntuarioEntry {
  id: number;
  procedimento_nome: string;
  dentista_nome: string;
  data_atendimento: string;
  dente_regiao: string;
  observacoes: string;
  retorno_data: string;
}

export interface FilaItem {
  id: number;
  agendamento_id: number;
  identifier: string;
  paciente_name: string;
  paciente_phone: string;
  tipo: string;
  janela_min: number | null;
  mensagem: string;
  enviar_apos: string;
  status: string;
  whatsapp_link: string;
  scheduled_date: string;
  start_time: string;
}
