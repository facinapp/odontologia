/** Tela Hoje — resumo do dia, próximas consultas, confirmações e retornos. */
import { useEffect, useState } from "preact/hooks";
import { api, isPlanoBloqueio, type Agendamento, type FilaItem } from "../api";
import { usePlano } from "../lib/plano";
import { RecursoPago } from "./recurso-pago";
import { formatBRL, hojeISO } from "../lib/format";
import { DateInput, parseDateInput, formatDateInput } from "./date-input";
import { EmptyState, PageSkeleton, StateError } from "./page-states";
import { ScreenHeader } from "./screen-header";
import { StatusPill } from "./status-pill";

export function HojeView() {
  const { recarregar: recarregarPlano, abrirPlano } = usePlano();
  const [retornoBloqueado, setRetornoBloqueado] = useState(false);
  const [data, setData] = useState(hojeISO());
  const [resumo, setResumo] = useState<null | {
    total: number; por_status: Record<string, number>; receita: number; proximos: Agendamento[];
  }>(null);
  const [fila, setFila] = useState<FilaItem[]>([]);
  const [retorno, setRetorno] = useState<Array<{
    paciente_id: number; paciente_name: string; paciente_phone: string;
    ultima_visita: string; dias_sem_visita: number; mensagem: string; whatsapp_link: string;
  }>>([]);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(true);
  const [forma, setForma] = useState<Record<number, string>>({});
  const [denteRegiao, setDenteRegiao] = useState<Record<number, string>>({});
  const [obsProntuario, setObsProntuario] = useState<Record<number, string>>({});
  const [retornoDias, setRetornoDias] = useState<Record<number, number>>({});

  async function carregar(d: string) {
    setCarregando(true);
    setErro("");
    try {
      const r = await api<{ total: number; por_status: Record<string, number>; receita: number; proximos: Agendamento[] }>(
        "GET", `/api/owner/resumo?data=${d}`,
      );
      setResumo(r);
      const f = await api<{ fila: FilaItem[] }>("GET", "/api/lembretes");
      setFila(f.fila);
      try {
        const ret = await api<{ lista: typeof retorno }>("GET", "/api/retencao/retorno");
        setRetorno(ret.lista);
        setRetornoBloqueado(false);
      } catch (e) {
        if (!isPlanoBloqueio(e)) throw e;
        setRetorno([]);
        setRetornoBloqueado(true);
      }
    } catch (e) {
      setErro((e as Error).message);
      setResumo(null);
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => { carregar(data); }, [data]);

  async function mudarStatus(id: number, status: string) {
    try {
      const body: Record<string, unknown> = { status };
      if (status === "concluido") {
        const f = forma[id];
        if (!f) { setErro("Escolha a forma de pagamento para concluir."); return; }
        body.forma_pagamento = f;
        const dr = denteRegiao[id]?.trim();
        const op = obsProntuario[id]?.trim();
        const rd = retornoDias[id];
        if (dr) body.dente_regiao = dr;
        if (op) body.observacoes_prontuario = op;
        if (rd && rd > 0) body.retorno_dias = rd;
      }
      await api("PATCH", `/api/owner/agendamentos/${id}/status`, body);
      if (status === "concluido") recarregarPlano();
      await carregar(data);
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function marcarEnviado(id: number) {
    try {
      await api("POST", `/api/lembretes/${id}/enviado`);
      await carregar(data);
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  const confirmacoes = fila.filter((f) => f.tipo === "confirmacao" && f.status === "pendente");
  const lembretesPendentes = fila.filter((f) => f.tipo === "lembrete" && f.status === "pendente");

  return (
    <div>
      <ScreenHeader
        title="Hoje"
        subtitle="Consultas do dia, confirmações e retornos."
      />
      <div style={{ marginBottom: 16 }}>
        <DateInput
          value={formatDateInput(data)}
          onChange={(v) => {
            const iso = parseDateInput(v);
            if (iso) setData(iso);
          }}
        />
      </div>

      {carregando && <PageSkeleton rows={4} label="Carregando o dia" />}
      {erro && !carregando && <StateError message={erro} onRetry={() => carregar(data)} />}

      {!carregando && !erro && resumo && (
        <>
          <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
            <div class="card" style={{ flex: 1, textAlign: "center" }}>
              <p class="font-mono" style={{ margin: 0, fontSize: 24, fontWeight: 700 }}>{resumo.total}</p>
              <p style={{ margin: 0, color: "#57534C", fontSize: 13 }}>consultas no dia</p>
            </div>
            <div class="card" style={{ flex: 1, textAlign: "center" }}>
              <p class="font-mono" style={{ margin: 0, fontSize: 24, fontWeight: 700 }}>{formatBRL(resumo.receita)}</p>
              <p style={{ margin: 0, color: "#57534C", fontSize: 13 }}>receita do dia</p>
            </div>
          </div>

          <h2 style={{ fontSize: 18, margin: "20px 0 12px" }}>Próximas consultas</h2>
          {resumo.proximos.length === 0 && (
            <EmptyState
              title="Nada agendado neste dia"
              description="Abra a Agenda para marcar uma consulta ou escolha outra data."
            />
          )}
          {resumo.proximos.map((b) => (
            <div key={b.id} class="card" style={{ marginBottom: 12 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                <p style={{ margin: 0, fontWeight: 600 }}>{b.paciente_name}</p>
                <StatusPill status={b.status} />
              </div>
              <p style={{ margin: "6px 0 0", color: "#4A4640", fontSize: 14 }}>
                {b.procedimento_name} com {b.dentista_name}
              </p>
              <p class="font-mono" style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
                {b.start_time} às {b.end_time} · {formatBRL(b.total)}
                {b.credito_origem !== "avulso" ? ` · ${b.credito_origem}` : ""}
              </p>
              <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 13 }}>Código {b.identifier}</p>
              {b.credito_origem === "avulso" && (b.status === "agendado" || b.status === "confirmado") && (
                <button
                  class="btn-secondary"
                  style={{ marginTop: 8, height: 44 }}
                  onClick={async () => {
                    try {
                      await api("POST", `/api/owner/agendamentos/${b.id}/usar-pacote`);
                      await carregar(data);
                    } catch (e) {
                      setErro((e as Error).message);
                    }
                  }}
                >
                  Usar crédito do pacote
                </button>
              )}
              {b.sinal_status === "pendente" && (
                <p style={{ margin: "8px 0 0", color: "#78440A", background: "#FBF0D9", borderRadius: 8, padding: "8px 10px", fontSize: 14 }}>
                  Sinal de {formatBRL(b.sinal_valor)} aguardando confirmação.
                  <button
                    style={{ background: "none", border: "none", color: "#78440A", fontWeight: 700, marginLeft: 8, cursor: "pointer", minHeight: 48 }}
                    onClick={async () => {
                      await api("POST", `/api/owner/agendamentos/${b.id}/sinal-confirmado`);
                      await carregar(data);
                    }}
                  >
                    Confirmar recebimento
                  </button>
                </p>
              )}
              {b.status === "confirmado" && (
                <div style={{ marginTop: 12 }}>
                  <label class="label" htmlFor={`dente-${b.id}`}>Dente ou região (opcional)</label>
                  <input
                    id={`dente-${b.id}`}
                    class="field"
                    placeholder="Ex.: 16, arcada superior"
                    value={denteRegiao[b.id] ?? ""}
                    onInput={(e) => setDenteRegiao({ ...denteRegiao, [b.id]: (e.target as HTMLInputElement).value })}
                  />
                  <div style={{ marginTop: 8 }}>
                    <label class="label" htmlFor={`obs-${b.id}`}>Observações do prontuário (opcional)</label>
                    <input
                      id={`obs-${b.id}`}
                      class="field"
                      placeholder="O que foi feito na consulta"
                      value={obsProntuario[b.id] ?? ""}
                      onInput={(e) => setObsProntuario({ ...obsProntuario, [b.id]: (e.target as HTMLInputElement).value })}
                    />
                  </div>
                  <div style={{ marginTop: 8 }}>
                    <label class="label" htmlFor={`ret-${b.id}`}>Retorno em (dias, opcional)</label>
                    <input
                      id={`ret-${b.id}`}
                      class="field"
                      type="number"
                      min={0}
                      placeholder="Ex.: 180"
                      value={retornoDias[b.id] ?? ""}
                      onInput={(e) => setRetornoDias({ ...retornoDias, [b.id]: Number((e.target as HTMLInputElement).value) })}
                    />
                  </div>
                </div>
              )}
              <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
                {b.status === "agendado" && (
                  <button class="btn-secondary touch-48" style={{ height: 48, flex: 1 }} onClick={() => mudarStatus(b.id, "confirmado")}>
                    Confirmar
                  </button>
                )}
                {b.status === "confirmado" && (
                  <>
                    <select
                      class="field"
                      style={{ height: 48, flex: 1 }}
                      value={forma[b.id] ?? ""}
                      onChange={(e) => setForma({ ...forma, [b.id]: (e.target as HTMLSelectElement).value })}
                    >
                      <option value="">Pagamento...</option>
                      <option value="pix">Pix</option>
                      <option value="dinheiro">Dinheiro</option>
                      <option value="cartao">Cartão</option>
                    </select>
                    <button class="btn-primary" style={{ height: 48, flex: 1 }} onClick={() => mudarStatus(b.id, "concluido")}>
                      Concluir
                    </button>
                  </>
                )}
                {(b.status === "agendado" || b.status === "confirmado") && (
                  <button class="btn-secondary" style={{ height: 48, flex: 1 }} onClick={() => mudarStatus(b.id, "cancelado")}>
                    Cancelar
                  </button>
                )}
              </div>
            </div>
          ))}

          <h2 style={{ fontSize: 18, margin: "24px 0 12px" }}>Confirmar hoje</h2>
          {confirmacoes.length === 0 ? (
            <EmptyState title="Nada para confirmar agora" description="Quando houver consultas para confirmar, o link do WhatsApp aparece aqui." />
          ) : confirmacoes.map((f) => (
            <div key={f.id} class="card" style={{ marginBottom: 12 }}>
              <p style={{ margin: 0, fontWeight: 600 }}>{f.paciente_name} · {f.identifier}</p>
              <p style={{ margin: "6px 0", color: "#4A4640", fontSize: 14 }}>{f.mensagem}</p>
              <div style={{ display: "flex", gap: 8 }}>
                <a href={f.whatsapp_link} target="_blank" rel="noreferrer" class="btn-primary" style={{ textDecoration: "none", height: 48, flex: 1 }}>
                  Enviar no WhatsApp
                </a>
                <button class="btn-secondary" style={{ height: 48, flex: 1 }} onClick={() => marcarEnviado(f.id)}>
                  Marcar enviado
                </button>
              </div>
            </div>
          ))}

          <h2 style={{ fontSize: 18, margin: "24px 0 12px" }}>Lembretes para enviar</h2>
          {lembretesPendentes.length === 0 ? (
            <EmptyState title="Nenhum lembrete pendente" description="A fila completa fica em Lembretes, no menu Mais." />
          ) : lembretesPendentes.map((f) => (
            <div key={f.id} class="card" style={{ marginBottom: 12 }}>
              <p style={{ margin: 0, fontWeight: 600 }}>{f.paciente_name} · {f.identifier}</p>
              <p style={{ margin: "6px 0", color: "#4A4640", fontSize: 14 }}>{f.mensagem}</p>
              <div style={{ display: "flex", gap: 8 }}>
                <a href={f.whatsapp_link} target="_blank" rel="noreferrer" class="btn-primary" style={{ textDecoration: "none", height: 48, flex: 1 }}>
                  Enviar no WhatsApp
                </a>
                <button class="btn-secondary" style={{ height: 48, flex: 1 }} onClick={() => marcarEnviado(f.id)}>
                  Marcar enviado
                </button>
              </div>
            </div>
          ))}

          <h2 style={{ fontSize: 18, margin: "24px 0 12px" }}>Hora de voltar</h2>
          {retornoBloqueado ? (
            <RecursoPago
              titulo="Pacientes que passaram do prazo de retorno"
              descricao="No plano pago, quem passou do prazo aparece aqui com a mensagem pronta para o seu WhatsApp. Os retornos que você marca ao concluir seguem salvos na ficha do paciente."
              onVerPlano={abrirPlano}
            />
          ) : retorno.length === 0 ? (
            <EmptyState title="Nenhum paciente para retorno agora" description="Quem passou do prazo de retorno aparece aqui com o texto pronto." />
          ) : retorno.map((r) => (
            <div key={r.paciente_id} class="card" style={{ marginBottom: 12 }}>
              <p style={{ margin: 0, fontWeight: 600 }}>{r.paciente_name}</p>
              <p style={{ margin: "4px 0", color: "#4A4640", fontSize: 14 }}>
                Última consulta {formatDateInput(r.ultima_visita)} · {r.dias_sem_visita} dias sem retorno
              </p>
              <p style={{ margin: "4px 0", color: "#4A4640", fontSize: 14 }}>{r.mensagem}</p>
              <a href={r.whatsapp_link} target="_blank" rel="noreferrer" class="btn-primary" style={{ textDecoration: "none", height: 48 }}>
                Chamar no WhatsApp
              </a>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
