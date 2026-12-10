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
      throw new Error((data as { error?: string }).error || `Erro ${res.status}`);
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
