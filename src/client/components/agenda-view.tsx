/** Tela Agenda — lista de consultas abertas e criação de nova consulta. */
import { useEffect, useState } from "preact/hooks";
import { api, isPlanoBloqueio, type Agendamento, type Procedimento, type Dentista } from "../api";
import { usePlano } from "../lib/plano";
import { formatBRL, formatPhone } from "../lib/format";
import { DateInput, parseDateInput, formatDateInput } from "./date-input";
import { EmptyState, PageSkeleton, StateError } from "./page-states";
import { ScreenHeader } from "./screen-header";
import { StatusPill } from "./status-pill";
import { FeedbackOk, FeedbackWarn } from "./feedback";

export function AgendaView() {
  const [procedimentos, setProcedimentos] = useState<Procedimento[]>([]);
  const [dentistas, setDentistas] = useState<Dentista[]>([]);
  const [agendamentos, setAgendamentos] = useState<Agendamento[]>([]);
  const [erro, setErro] = useState("");
  const [ok, setOk] = useState("");
  const [carregando, setCarregando] = useState(true);
  const [mostrarForm, setMostrarForm] = useState(false);
  const [avisoPlano, setAvisoPlano] = useState("");
  const { plano, recarregar: recarregarPlano, abrirPlano } = usePlano();
  const pausado = plano ? !plano.pode_criar_consulta : false;
  const [novaConsulta, setNovaConsulta] = useState({
    nome: "", telefone: "", procedimento_id: 0, dentista_id: 0, data: "", hora: "",
  });

  async function carregar() {
    setCarregando(true);
    setErro("");
    try {
      const [a, p, ag] = await Promise.all([
        api<{ procedimentos: Procedimento[] }>("GET", "/api/owner/procedimentos"),
        api<{ dentistas: Dentista[] }>("GET", "/api/owner/dentistas"),
        api<{ agendamentos: Agendamento[] }>("GET", "/api/owner/agendamentos"),
      ]);
      setProcedimentos(a.procedimentos);
      setDentistas(p.dentistas);
      setAgendamentos(ag.agendamentos.filter((x) => x.status === "agendado" || x.status === "confirmado").slice(0, 40));
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => { carregar(); }, []);

  async function criarConsulta() {
    setErro("");
    setOk("");
    try {
      const iso = parseDateInput(novaConsulta.data) || novaConsulta.data;
      const res = await api<{ identifier: string }>("POST", "/api/owner/agendamentos", {
        nome: novaConsulta.nome,
        telefone: novaConsulta.telefone,
        procedimento_id: novaConsulta.procedimento_id,
        dentista_id: novaConsulta.dentista_id,
        data: iso,
        hora: novaConsulta.hora,
      });
      setNovaConsulta({ nome: "", telefone: "", procedimento_id: 0, dentista_id: 0, data: "", hora: "" });
      setMostrarForm(false);
      setOk(`Consulta criada: ${res.identifier}`);
      await carregar();
    } catch (e) {
      if (isPlanoBloqueio(e)) {
        setAvisoPlano((e as Error).message);
        setMostrarForm(false);
        recarregarPlano();
        return;
      }
      setErro((e as Error).message);
    }
  }

  async function cancelarConsulta(id: number) {
    setErro("");
    setOk("");
    try {
      await api("PATCH", `/api/owner/agendamentos/${id}/status`, { status: "cancelado" });
      setOk("Consulta cancelada.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  if (carregando && agendamentos.length === 0 && !erro) {
    return <PageSkeleton rows={5} label="Carregando agenda" />;
  }

  return (
    <div>
      <ScreenHeader
        title="Agenda"
        subtitle="Consultas abertas e marcação rápida."
        action={
          <button
            class="btn-primary"
            style={{ width: "auto", height: 48, padding: "0 16px" }}
            disabled={pausado && !mostrarForm}
            aria-describedby={pausado ? "agenda-pausada" : undefined}
            onClick={() => setMostrarForm((v) => !v)}
          >
            {mostrarForm ? "Fechar" : "Nova"}
          </button>
        }
      />
      {erro && <StateError message={erro} onRetry={carregar} />}
      <FeedbackOk message={ok} />
      {(pausado || avisoPlano) && (
        <div id="agenda-pausada" class="agenda-pausada">
          <FeedbackWarn
            message={avisoPlano || "O limite de consultas do plano grátis deste mês acabou e a carência terminou. As consultas já marcadas seguem normais e podem ser concluídas."}
          />
          <button type="button" class="btn-secondary" style={{ height: 48, marginTop: 8 }} onClick={abrirPlano}>
            Ver plano e uso do mês
          </button>
        </div>
      )}

      {mostrarForm && (
        <div class="card" style={{ marginBottom: 16 }}>
          <p style={{ margin: "0 0 12px", fontWeight: 600 }}>Nova consulta</p>
          <label class="label">Nome do paciente</label>
          <input class="field" placeholder="Nome completo" value={novaConsulta.nome} onInput={(e) => setNovaConsulta({ ...novaConsulta, nome: (e.target as HTMLInputElement).value })} />
          <div style={{ marginTop: 12 }}>
            <label class="label">Telefone com DDD</label>
            <input class="field" inputMode="tel" placeholder="(00) 00000-0000" value={novaConsulta.telefone} onInput={(e) => setNovaConsulta({ ...novaConsulta, telefone: formatPhone((e.target as HTMLInputElement).value) })} />
          </div>
          <div style={{ marginTop: 12 }}>
            <label class="label">Procedimento</label>
            <select class="field" value={novaConsulta.procedimento_id} onChange={(e) => setNovaConsulta({ ...novaConsulta, procedimento_id: Number((e.target as HTMLSelectElement).value) })}>
              <option value={0}>Escolha...</option>
              {procedimentos.map((p) => <option key={p.id} value={p.id}>{p.name} · {formatBRL(p.price)}</option>)}
            </select>
          </div>
          <div style={{ marginTop: 12 }}>
            <label class="label">Dentista</label>
            <select class="field" value={novaConsulta.dentista_id} onChange={(e) => setNovaConsulta({ ...novaConsulta, dentista_id: Number((e.target as HTMLSelectElement).value) })}>
              <option value={0}>Escolha...</option>
              {dentistas.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </div>
          <div style={{ display: "flex", gap: 12, marginTop: 12 }}>
            <div style={{ flex: 1 }}>
              <label class="label">Data</label>
              <DateInput value={novaConsulta.data} onChange={(v) => setNovaConsulta({ ...novaConsulta, data: v })} />
            </div>
            <div style={{ flex: 1 }}>
              <label class="label">Hora</label>
              <input class="field" placeholder="HH:MM" value={novaConsulta.hora} onInput={(e) => setNovaConsulta({ ...novaConsulta, hora: (e.target as HTMLInputElement).value })} />
            </div>
          </div>
          <button
            class="btn-primary"
            style={{ marginTop: 16 }}
            disabled={!novaConsulta.nome || !novaConsulta.telefone || !novaConsulta.procedimento_id || !novaConsulta.dentista_id || !novaConsulta.data || !novaConsulta.hora}
            onClick={criarConsulta}
          >
            Criar consulta
          </button>
        </div>
      )}

      {agendamentos.length === 0 && !erro && (
        <EmptyState
          title="Nenhuma consulta aberta"
          description={pausado
            ? "Consultas novas voltam quando o mês virar ou com o plano pago."
            : "Marque uma consulta pelo formulário ou peça ao paciente para agendar na página pública."}
          action={pausado ? undefined : (
            <button class="btn-primary" onClick={() => setMostrarForm(true)}>Marcar consulta</button>
          )}
        />
      )}

      {agendamentos.map((b) => (
        <div key={b.id} class="card" style={{ marginBottom: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
            <p style={{ margin: 0, fontWeight: 600 }}>{b.paciente_name}</p>
            <StatusPill status={b.status} />
          </div>
          <p style={{ margin: "6px 0 0", color: "#4A4640", fontSize: 14 }}>
            {b.procedimento_name} com {b.dentista_name}
          </p>
          <p class="font-mono" style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
            {formatDateInput(b.scheduled_date)} às {b.start_time} · {formatBRL(b.total)}
          </p>
          <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 13 }}>Código {b.identifier}</p>
          <button class="btn-secondary" style={{ height: 48, marginTop: 12 }} onClick={() => cancelarConsulta(b.id)}>
            Cancelar
          </button>
        </div>
      ))}
    </div>
  );
}
