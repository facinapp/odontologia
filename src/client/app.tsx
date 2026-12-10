/** Painel do dono — hoje, agenda, pacientes e caixa (navegação inferior, 4 abas). */
import { useEffect, useState } from "preact/hooks";
import {
  api, getToken, setToken,
  type Agendamento, type Procedimento, type Dentista, type Paciente, type Pacote, type FilaItem, type ProntuarioEntry,
} from "./api";
import { LoginView } from "./components/login-view";
import { SettingsView } from "./components/settings-view";
import { MessagesView } from "./components/messages-view";
import { DateInput, parseDateInput, formatDateInput } from "./components/date-input";
import { LoadBusy, LoadError } from "./components/load-state";

function formatBRL(value: number): string {
  return (value ?? 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function formatPhone(value: string): string {
  const d = value.replace(/\D/g, "").slice(0, 11);
  if (d.length === 0) return "";
  if (d.length <= 2) return `(${d}`;
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}

function hojeISO(): string {
  return new Date().toISOString().slice(0, 10);
}

function statusPill(status: string): { bg: string; color: string; label: string } {
  switch (status) {
    case "agendado": return { bg: "#FBF0D9", color: "#78440A", label: "Agendado" };
    case "confirmado": return { bg: "#E3F1EA", color: "#0D4F2F", label: "Confirmado" };
    case "concluido": return { bg: "#E3F1EA", color: "#0D4F2F", label: "Concluído" };
    case "cancelado": return { bg: "#FBE6E4", color: "#8B1D1D", label: "Cancelado" };
    default: return { bg: "#E7E2D7", color: "#4A4640", label: status };
  }
}

type Aba = "hoje" | "agenda" | "pacientes" | "caixa" | "mensagens" | "config";

export function App() {
  const [logado, setLogado] = useState(false);
  const [checando, setChecando] = useState(true);
  const [erroSessao, setErroSessao] = useState("");
  const [aba, setAba] = useState<Aba>("hoje");

  function checarSessao() {
    setChecando(true);
    setErroSessao("");
    const token = getToken();
    if (!token) {
      api<{ hasPin: boolean; accessConfigured?: boolean }>("GET", "/api/owner/status")
        .then((s) => {
          if (!s.hasPin && !s.accessConfigured) setLogado(true);
          setChecando(false);
        })
        .catch((e) => {
          setErroSessao((e as Error).message || "Não foi possível verificar a sessão.");
          setChecando(false);
        });
    } else {
      setLogado(true);
      setChecando(false);
    }
  }

  useEffect(() => { checarSessao(); }, []);

  if (checando) return <p style={{ padding: 20, color: "#57534C" }}>Carregando...</p>;
  if (erroSessao && !logado) {
    return (
      <div style={{ maxWidth: 480, margin: "0 auto", padding: 20 }}>
        <LoadError mensagem={erroSessao} onRetry={checarSessao} />
      </div>
    );
  }
  if (!logado) return <LoginView onLogin={() => setLogado(true)} />;

  const navTabs: Aba[] = ["hoje", "agenda", "pacientes", "caixa"];

  return (
    <div style={{ maxWidth: 480, margin: "0 auto", padding: "20px 20px 96px" }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "12px 0" }}>
        <p style={{ margin: 0, fontWeight: 700, fontSize: 24, color: "#12663D" }}>facin</p>
        <div style={{ display: "flex", gap: 8 }}>
          <button class="btn-secondary" style={{ width: "auto", height: 40, padding: "0 12px" }} onClick={() => setAba("mensagens")}>
            Mensagens
          </button>
          <button class="btn-secondary" style={{ width: "auto", height: 40, padding: "0 12px" }} onClick={() => setAba("config")}>
            Ajustes
          </button>
          <button
            class="btn-secondary"
            style={{ width: "auto", height: 40, padding: "0 12px" }}
            onClick={() => { setToken(null); setLogado(false); }}
          >
            Sair
          </button>
        </div>
      </header>

      {aba === "hoje" && <Hoje />}
      {aba === "agenda" && <AgendaTab />}
      {aba === "pacientes" && <PacientesTab />}
      {aba === "caixa" && <CaixaTab />}
      {aba === "mensagens" && <MessagesView />}
      {aba === "config" && <SettingsView />}

      <nav
        style={{
          position: "fixed", left: 0, right: 0, bottom: 0, background: "#FAF8F4",
          borderTop: "1px solid #D4CEC2", display: "flex", zIndex: 10,
        }}
      >
        {navTabs.map((t) => (
          <button
            key={t}
            style={{
              flex: 1, height: 64, border: "none", cursor: "pointer",
              background: "none", color: aba === t ? "#12663D" : "#57534C",
              fontWeight: aba === t ? 700 : 500, fontSize: 14,
            }}
            onClick={() => setAba(t)}
          >
            {t === "hoje" && "Hoje"}
            {t === "agenda" && "Agenda"}
            {t === "pacientes" && "Pacientes"}
            {t === "caixa" && "Caixa"}
          </button>
        ))}
      </nav>
    </div>
  );
}

function Hoje() {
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
      const ret = await api<{ lista: typeof retorno }>("GET", "/api/retencao/retorno");
      setRetorno(ret.lista);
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

  return (
    <div>
      <h1 style={{ fontSize: 24, margin: "8px 0 4px" }}>Hoje</h1>
      <div style={{ marginBottom: 16 }}>
        <DateInput
          value={formatDateInput(data)}
          onChange={(v) => {
            const iso = parseDateInput(v);
            if (iso) setData(iso);
          }}
        />
      </div>
      {carregando && <LoadBusy>Carregando o dia...</LoadBusy>}
      {erro && !carregando && <LoadError mensagem={erro} onRetry={() => carregar(data)} />}
      {resumo && (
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
      )}

      <h2 style={{ fontSize: 18, margin: "20px 0 12px" }}>Próximas consultas</h2>
      {resumo?.proximos.length === 0 && <p style={{ color: "#57534C" }}>Nada agendado neste dia.</p>}
      {resumo?.proximos.map((b) => {
        const pill = statusPill(b.status);
        return (
          <div key={b.id} class="card" style={{ marginBottom: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
              <p style={{ margin: 0, fontWeight: 600 }}>{b.paciente_name}</p>
              <span class="pill" style={{ background: pill.bg, color: pill.color }}>{pill.label}</span>
            </div>
            <p style={{ margin: "6px 0 0", color: "#4A4640", fontSize: 14 }}>
              {b.procedimento_name} com {b.dentista_name}
            </p>
            <p class="font-mono" style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
              {b.start_time} às {b.end_time} · {formatBRL(b.total)}
              {b.credito_origem !== "avulso" ? ` · ${b.credito_origem}` : ""}
            </p>
            <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 13 }}>Código {b.identifier}</p>
            {b.sinal_status === "pendente" && (
              <p style={{ margin: "8px 0 0", color: "#78440A", background: "#FBF0D9", borderRadius: 8, padding: "8px 10px", fontSize: 14 }}>
                Sinal de {formatBRL(b.sinal_valor)} aguardando confirmação.
                <button
                  style={{ background: "none", border: "none", color: "#78440A", fontWeight: 700, marginLeft: 8, cursor: "pointer" }}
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
                <button class="btn-secondary" style={{ height: 44, flex: 1 }} onClick={() => mudarStatus(b.id, "confirmado")}>
                  Confirmar
                </button>
              )}
              {b.status === "confirmado" && (
                <>
                  <select
                    class="field"
                    style={{ height: 44, flex: 1 }}
                    value={forma[b.id] ?? ""}
                    onChange={(e) => setForma({ ...forma, [b.id]: (e.target as HTMLSelectElement).value })}
                  >
                    <option value="">Pagamento...</option>
                    <option value="pix">Pix</option>
                    <option value="dinheiro">Dinheiro</option>
                    <option value="cartao">Cartão</option>
                  </select>
                  <button class="btn-primary" style={{ height: 44, flex: 1 }} onClick={() => mudarStatus(b.id, "concluido")}>
                    Concluir
                  </button>
                </>
              )}
              {(b.status === "agendado" || b.status === "confirmado") && (
                <button class="btn-secondary" style={{ height: 44, flex: 1 }} onClick={() => mudarStatus(b.id, "cancelado")}>
                  Cancelar
                </button>
              )}
            </div>
          </div>
        );
      })}

      <h2 style={{ fontSize: 18, margin: "24px 0 12px" }}>Confirmar hoje</h2>
      {fila.filter((f) => f.tipo === "confirmacao" && f.status === "pendente").length === 0 && (
        <p style={{ color: "#57534C" }}>Nada para confirmar agora.</p>
      )}
      {fila.filter((f) => f.tipo === "confirmacao" && f.status === "pendente").map((f) => (
        <div key={f.id} class="card" style={{ marginBottom: 12 }}>
          <p style={{ margin: 0, fontWeight: 600 }}>{f.paciente_name} · {f.identifier}</p>
          <p style={{ margin: "6px 0", color: "#4A4640", fontSize: 14 }}>{f.mensagem}</p>
          <div style={{ display: "flex", gap: 8 }}>
            <a href={f.whatsapp_link} target="_blank" rel="noreferrer" class="btn-primary" style={{ textDecoration: "none", height: 44, flex: 1 }}>
              Enviar no WhatsApp
            </a>
            <button class="btn-secondary" style={{ height: 44, flex: 1 }} onClick={() => marcarEnviado(f.id)}>
              Marcar enviado
            </button>
          </div>
        </div>
      ))}

      <h2 style={{ fontSize: 18, margin: "24px 0 12px" }}>Lembretes para enviar</h2>
      {fila.filter((f) => f.tipo === "lembrete" && f.status === "pendente").length === 0 && (
        <p style={{ color: "#57534C" }}>Nenhum lembrete pendente.</p>
      )}
      {fila.filter((f) => f.tipo === "lembrete" && f.status === "pendente").map((f) => (
        <div key={f.id} class="card" style={{ marginBottom: 12 }}>
          <p style={{ margin: 0, fontWeight: 600 }}>{f.paciente_name} · {f.identifier}</p>
          <p style={{ margin: "6px 0", color: "#4A4640", fontSize: 14 }}>{f.mensagem}</p>
          <div style={{ display: "flex", gap: 8 }}>
            <a href={f.whatsapp_link} target="_blank" rel="noreferrer" class="btn-primary" style={{ textDecoration: "none", height: 44, flex: 1 }}>
              Enviar no WhatsApp
            </a>
            <button class="btn-secondary" style={{ height: 44, flex: 1 }} onClick={() => marcarEnviado(f.id)}>
              Marcar enviado
            </button>
          </div>
        </div>
      ))}

      <h2 style={{ fontSize: 18, margin: "24px 0 12px" }}>Hora de voltar</h2>
      {retorno.length === 0 && <p style={{ color: "#57534C" }}>Nenhum paciente para retorno agora.</p>}
      {retorno.map((r) => (
        <div key={r.paciente_id} class="card" style={{ marginBottom: 12 }}>
          <p style={{ margin: 0, fontWeight: 600 }}>{r.paciente_name}</p>
          <p style={{ margin: "4px 0", color: "#4A4640", fontSize: 14 }}>
            Última consulta {formatDateInput(r.ultima_visita)} · {r.dias_sem_visita} dias sem retorno
          </p>
          <p style={{ margin: "4px 0", color: "#4A4640", fontSize: 14 }}>{r.mensagem}</p>
          <a href={r.whatsapp_link} target="_blank" rel="noreferrer" class="btn-primary" style={{ textDecoration: "none", height: 44 }}>
            Chamar no WhatsApp
          </a>
        </div>
      ))}
    </div>
  );
}

function AgendaTab() {
  const [procedimentos, setProcedimentos] = useState<Procedimento[]>([]);
  const [dentistas, setDentistas] = useState<Dentista[]>([]);
  const [pacotes, setPacotes] = useState<Pacote[]>([]);
  const [agendamentos, setAgendamentos] = useState<Agendamento[]>([]);
  const [erro, setErro] = useState("");
  const [ok, setOk] = useState("");
  const [carregando, setCarregando] = useState(true);
  const [editProc, setEditProc] = useState<null | Procedimento>(null);
  const [editDent, setEditDent] = useState<null | Dentista>(null);
  const [editPacote, setEditPacote] = useState<null | Pacote>(null);
  const [novoProc, setNovoProc] = useState({
    name: "", description: "", duration: 45, price: 120, exige_sinal: 0,
  });
  const [novoDent, setNovoDent] = useState({
    name: "", title: "", cro: "", comissao_percent: 0,
  });
  const [novoPacote, setNovoPacote] = useState({
    nome: "", sessoes_inclusas: 3, preco: 0, validade_dias: 90,
  });
  const [novaConsulta, setNovaConsulta] = useState({
    nome: "", telefone: "", procedimento_id: 0, dentista_id: 0, data: "", hora: "",
  });

  async function carregar() {
    setCarregando(true);
    setErro("");
    try {
      const [a, p, pc, ag] = await Promise.all([
        api<{ procedimentos: Procedimento[] }>("GET", "/api/owner/procedimentos"),
        api<{ dentistas: Dentista[] }>("GET", "/api/owner/dentistas"),
        api<{ pacotes: Pacote[] }>("GET", "/api/owner/pacotes"),
        api<{ agendamentos: Agendamento[] }>("GET", "/api/owner/agendamentos"),
      ]);
      setProcedimentos(a.procedimentos);
      setDentistas(p.dentistas);
      setPacotes(pc.pacotes);
      setAgendamentos(ag.agendamentos.filter((x) => x.status === "agendado" || x.status === "confirmado").slice(0, 30));
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => { carregar(); }, []);

  async function criarProcedimento() {
    setErro("");
    setOk("");
    try {
      await api("POST", "/api/owner/procedimentos", {
        ...novoProc,
        color: "#12663D",
        category: "odontologia",
      });
      setNovoProc({ name: "", description: "", duration: 45, price: 120, exige_sinal: 0 });
      setOk("Procedimento criado.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function salvarProcedimento() {
    if (!editProc) return;
    setErro("");
    setOk("");
    try {
      await api("PUT", `/api/owner/procedimentos/${editProc.id}`, editProc);
      setEditProc(null);
      setOk("Procedimento atualizado.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function removerProcedimento(id: number) {
    setErro("");
    setOk("");
    try {
      await api("DELETE", `/api/owner/procedimentos/${id}`);
      setOk("Procedimento removido.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function criarDentista() {
    setErro("");
    setOk("");
    try {
      await api("POST", "/api/owner/dentistas", {
        ...novoDent,
        email: "",
        color: "#12663D",
      });
      setNovoDent({ name: "", title: "", cro: "", comissao_percent: 0 });
      setOk("Dentista cadastrado.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function salvarDentista() {
    if (!editDent) return;
    setErro("");
    setOk("");
    try {
      await api("PUT", `/api/owner/dentistas/${editDent.id}`, editDent);
      setEditDent(null);
      setOk("Dentista atualizado.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function removerDentista(id: number) {
    setErro("");
    setOk("");
    try {
      await api("DELETE", `/api/owner/dentistas/${id}`);
      setOk("Dentista removido.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function criarPacote() {
    setErro("");
    setOk("");
    try {
      await api("POST", "/api/owner/pacotes", { ...novoPacote, ativo: 1 });
      setNovoPacote({ nome: "", sessoes_inclusas: 3, preco: 0, validade_dias: 90 });
      setOk("Pacote criado.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function salvarPacote() {
    if (!editPacote) return;
    setErro("");
    setOk("");
    try {
      await api("PUT", `/api/owner/pacotes/${editPacote.id}`, editPacote);
      setEditPacote(null);
      setOk("Pacote atualizado.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function desativarPacote(p: Pacote) {
    setErro("");
    setOk("");
    try {
      await api("PUT", `/api/owner/pacotes/${p.id}`, { ...p, ativo: p.ativo ? 0 : 1 });
      setOk(p.ativo ? "Pacote desativado." : "Pacote reativado.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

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
      setOk(`Consulta criada: ${res.identifier}`);
      await carregar();
    } catch (e) {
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

  if (carregando && procedimentos.length === 0 && !erro) {
    return <LoadBusy>Carregando agenda...</LoadBusy>;
  }

  return (
    <div>
      <h1 style={{ fontSize: 24, margin: "8px 0 4px" }}>Agenda</h1>
      <p style={{ color: "#57534C", margin: "0 0 16px" }}>Consultas, procedimentos, dentistas e pacotes.</p>
      {erro && <LoadError mensagem={erro} onRetry={carregar} />}
      {ok && <p style={{ color: "#0D4F2F", background: "#E3F1EA", borderRadius: 12, padding: 12 }}>{ok}</p>}

      <h2 style={{ fontSize: 18, margin: "20px 0 12px" }}>Consultas</h2>
      {agendamentos.length === 0 && <p style={{ color: "#57534C" }}>Nenhuma consulta aberta.</p>}
      {agendamentos.map((b) => {
        const pill = statusPill(b.status);
        return (
          <div key={b.id} class="card" style={{ marginBottom: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
              <p style={{ margin: 0, fontWeight: 600 }}>{b.paciente_name}</p>
              <span class="pill" style={{ background: pill.bg, color: pill.color }}>{pill.label}</span>
            </div>
            <p style={{ margin: "6px 0 0", color: "#4A4640", fontSize: 14 }}>
              {b.procedimento_name} com {b.dentista_name}
            </p>
            <p class="font-mono" style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
              {formatDateInput(b.scheduled_date)} às {b.start_time} · {formatBRL(b.total)}
            </p>
            <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 13 }}>Código {b.identifier}</p>
            <button class="btn-secondary" style={{ height: 44, marginTop: 12 }} onClick={() => cancelarConsulta(b.id)}>
              Cancelar
            </button>
          </div>
        );
      })}

      <div class="card" style={{ marginTop: 8 }}>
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

      <h2 style={{ fontSize: 18, margin: "24px 0 12px" }}>Procedimentos</h2>
      {procedimentos.map((a) => (
        <div key={a.id} class="card" style={{ marginBottom: 12 }}>
          {editProc?.id === a.id ? (
            <div>
              <label class="label">Nome</label>
              <input class="field" value={editProc.name} onInput={(e) => setEditProc({ ...editProc, name: (e.target as HTMLInputElement).value })} />
              <div style={{ marginTop: 8 }}>
                <label class="label">Descrição</label>
                <input class="field" value={editProc.description} onInput={(e) => setEditProc({ ...editProc, description: (e.target as HTMLInputElement).value })} />
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                <div style={{ flex: 1 }}>
                  <label class="label">Duração</label>
                  <input class="field" type="number" value={editProc.duration} onInput={(e) => setEditProc({ ...editProc, duration: Number((e.target as HTMLInputElement).value) })} />
                </div>
                <div style={{ flex: 1 }}>
                  <label class="label">Preço</label>
                  <input class="field" type="number" value={editProc.price} onInput={(e) => setEditProc({ ...editProc, price: Number((e.target as HTMLInputElement).value) })} />
                </div>
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <button class="btn-primary" style={{ height: 44 }} onClick={salvarProcedimento}>Salvar</button>
                <button class="btn-secondary" style={{ height: 44 }} onClick={() => setEditProc(null)}>Cancelar</button>
              </div>
            </div>
          ) : (
            <>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                <p style={{ margin: 0, fontWeight: 600 }}>{a.name}</p>
                <p class="font-mono" style={{ margin: 0, fontWeight: 700 }}>{formatBRL(a.price)}</p>
              </div>
              <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
                {a.duration} min{a.exige_sinal ? " · exige sinal" : ""}
              </p>
              <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <button class="btn-secondary" style={{ height: 44, flex: 1 }} onClick={() => setEditProc(a)}>Editar</button>
                <button class="btn-secondary" style={{ height: 44, flex: 1 }} onClick={() => removerProcedimento(a.id)}>Remover</button>
              </div>
            </>
          )}
        </div>
      ))}
      <div class="card" style={{ marginTop: 8 }}>
        <p style={{ margin: "0 0 12px", fontWeight: 600 }}>Novo procedimento</p>
        <label class="label">Nome</label>
        <input class="field" placeholder="Ex.: Limpeza" value={novoProc.name} onInput={(e) => setNovoProc({ ...novoProc, name: (e.target as HTMLInputElement).value })} />
        <div style={{ marginTop: 12 }}>
          <label class="label">Descrição</label>
          <input class="field" placeholder="O que inclui" value={novoProc.description} onInput={(e) => setNovoProc({ ...novoProc, description: (e.target as HTMLInputElement).value })} />
        </div>
        <div style={{ display: "flex", gap: 12, marginTop: 12 }}>
          <div style={{ flex: 1 }}>
            <label class="label">Duração (min)</label>
            <input class="field" type="number" value={novoProc.duration} onInput={(e) => setNovoProc({ ...novoProc, duration: Number((e.target as HTMLInputElement).value) })} />
          </div>
          <div style={{ flex: 1 }}>
            <label class="label">Preço (R$)</label>
            <input class="field" type="number" value={novoProc.price} onInput={(e) => setNovoProc({ ...novoProc, price: Number((e.target as HTMLInputElement).value) })} />
          </div>
        </div>
        <button class="btn-primary" style={{ marginTop: 16 }} disabled={!novoProc.name} onClick={criarProcedimento}>
          Criar procedimento
        </button>
      </div>

      <h2 style={{ fontSize: 18, margin: "24px 0 12px" }}>Dentistas</h2>
      {dentistas.map((p) => (
        <div key={p.id} class="card" style={{ marginBottom: 12 }}>
          {editDent?.id === p.id ? (
            <div>
              <label class="label">Nome</label>
              <input class="field" value={editDent.name} onInput={(e) => setEditDent({ ...editDent, name: (e.target as HTMLInputElement).value })} />
              <div style={{ marginTop: 8 }}>
                <label class="label">Especialidade</label>
                <input class="field" value={editDent.title} onInput={(e) => setEditDent({ ...editDent, title: (e.target as HTMLInputElement).value })} />
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                <div style={{ flex: 1 }}>
                  <label class="label">CRO</label>
                  <input class="field" value={editDent.cro} onInput={(e) => setEditDent({ ...editDent, cro: (e.target as HTMLInputElement).value })} />
                </div>
                <div style={{ flex: 1 }}>
                  <label class="label">Comissão %</label>
                  <input class="field" type="number" value={editDent.comissao_percent ?? 0} onInput={(e) => setEditDent({ ...editDent, comissao_percent: Number((e.target as HTMLInputElement).value) })} />
                </div>
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <button class="btn-primary" style={{ height: 44 }} onClick={salvarDentista}>Salvar</button>
                <button class="btn-secondary" style={{ height: 44 }} onClick={() => setEditDent(null)}>Cancelar</button>
              </div>
            </div>
          ) : (
            <>
              <p style={{ margin: 0, fontWeight: 600 }}>{p.name}</p>
              <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
                {p.title}{p.cro ? ` · CRO ${p.cro}` : ""}
                {p.comissao_percent ? ` · comissão ${p.comissao_percent}%` : ""}
              </p>
              <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <button class="btn-secondary" style={{ height: 44, flex: 1 }} onClick={() => setEditDent(p)}>Editar</button>
                <button class="btn-secondary" style={{ height: 44, flex: 1 }} onClick={() => removerDentista(p.id)}>Remover</button>
              </div>
            </>
          )}
        </div>
      ))}
      <div class="card" style={{ marginTop: 8 }}>
        <p style={{ margin: "0 0 12px", fontWeight: 600 }}>Novo dentista</p>
        <label class="label">Nome</label>
        <input class="field" placeholder="Nome do dentista" value={novoDent.name} onInput={(e) => setNovoDent({ ...novoDent, name: (e.target as HTMLInputElement).value })} />
        <div style={{ marginTop: 12 }}>
          <label class="label">Especialidade</label>
          <input class="field" placeholder="Ex.: Clínica geral" value={novoDent.title} onInput={(e) => setNovoDent({ ...novoDent, title: (e.target as HTMLInputElement).value })} />
        </div>
        <div style={{ display: "flex", gap: 12, marginTop: 12 }}>
          <div style={{ flex: 1 }}>
            <label class="label">CRO</label>
            <input class="field" placeholder="00000" value={novoDent.cro} onInput={(e) => setNovoDent({ ...novoDent, cro: (e.target as HTMLInputElement).value })} />
          </div>
          <div style={{ flex: 1 }}>
            <label class="label">Comissão %</label>
            <input class="field" type="number" value={novoDent.comissao_percent} onInput={(e) => setNovoDent({ ...novoDent, comissao_percent: Number((e.target as HTMLInputElement).value) })} />
          </div>
        </div>
        <button class="btn-primary" style={{ marginTop: 16 }} disabled={!novoDent.name} onClick={criarDentista}>
          Cadastrar dentista
        </button>
      </div>

      <h2 style={{ fontSize: 18, margin: "24px 0 12px" }}>Pacotes</h2>
      {pacotes.map((p) => (
        <div key={p.id} class="card" style={{ marginBottom: 12, opacity: p.ativo ? 1 : 0.6 }}>
          {editPacote?.id === p.id ? (
            <div>
              <label class="label">Nome</label>
              <input class="field" value={editPacote.nome} onInput={(e) => setEditPacote({ ...editPacote, nome: (e.target as HTMLInputElement).value })} />
              <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                <div style={{ flex: 1 }}>
                  <label class="label">Sessões</label>
                  <input class="field" type="number" value={editPacote.sessoes_inclusas} onInput={(e) => setEditPacote({ ...editPacote, sessoes_inclusas: Number((e.target as HTMLInputElement).value) })} />
                </div>
                <div style={{ flex: 1 }}>
                  <label class="label">Preço</label>
                  <input class="field" type="number" value={editPacote.preco} onInput={(e) => setEditPacote({ ...editPacote, preco: Number((e.target as HTMLInputElement).value) })} />
                </div>
              </div>
              <div style={{ marginTop: 8 }}>
                <label class="label">Validade (dias)</label>
                <input class="field" type="number" value={editPacote.validade_dias} onInput={(e) => setEditPacote({ ...editPacote, validade_dias: Number((e.target as HTMLInputElement).value) })} />
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <button class="btn-primary" style={{ height: 44 }} onClick={salvarPacote}>Salvar</button>
                <button class="btn-secondary" style={{ height: 44 }} onClick={() => setEditPacote(null)}>Cancelar</button>
              </div>
            </div>
          ) : (
            <>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                <p style={{ margin: 0, fontWeight: 600 }}>{p.nome}{p.ativo ? "" : " (inativo)"}</p>
                <p class="font-mono" style={{ margin: 0, fontWeight: 700 }}>{formatBRL(p.preco)}</p>
              </div>
              <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
                {p.sessoes_inclusas} sessões · válido por {p.validade_dias} dias
              </p>
              <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <button class="btn-secondary" style={{ height: 44, flex: 1 }} onClick={() => setEditPacote(p)}>Editar</button>
                <button class="btn-secondary" style={{ height: 44, flex: 1 }} onClick={() => desativarPacote(p)}>
                  {p.ativo ? "Desativar" : "Reativar"}
                </button>
              </div>
            </>
          )}
        </div>
      ))}
      <div class="card" style={{ marginTop: 8 }}>
        <p style={{ margin: "0 0 12px", fontWeight: 600 }}>Novo pacote</p>
        <label class="label">Nome</label>
        <input class="field" placeholder="Ex.: Clareamento 3 sessões" value={novoPacote.nome} onInput={(e) => setNovoPacote({ ...novoPacote, nome: (e.target as HTMLInputElement).value })} />
        <div style={{ display: "flex", gap: 12, marginTop: 12 }}>
          <div style={{ flex: 1 }}>
            <label class="label">Sessões</label>
            <input class="field" type="number" value={novoPacote.sessoes_inclusas} onInput={(e) => setNovoPacote({ ...novoPacote, sessoes_inclusas: Number((e.target as HTMLInputElement).value) })} />
          </div>
          <div style={{ flex: 1 }}>
            <label class="label">Preço (R$)</label>
            <input class="field" type="number" value={novoPacote.preco} onInput={(e) => setNovoPacote({ ...novoPacote, preco: Number((e.target as HTMLInputElement).value) })} />
          </div>
        </div>
        <div style={{ marginTop: 12 }}>
          <label class="label">Validade (dias)</label>
          <input class="field" type="number" value={novoPacote.validade_dias} onInput={(e) => setNovoPacote({ ...novoPacote, validade_dias: Number((e.target as HTMLInputElement).value) })} />
        </div>
        <button class="btn-primary" style={{ marginTop: 16 }} disabled={!novoPacote.nome} onClick={criarPacote}>
          Criar pacote
        </button>
      </div>
    </div>
  );
}

function PacientesTab() {
  const [pacientes, setPacientes] = useState<Paciente[]>([]);
  const [busca, setBusca] = useState("");
  const [selecionado, setSelecionado] = useState<Paciente | null>(null);
  const [pacotesPaciente, setPacotesPaciente] = useState<Array<{ pacote_nome: string; creditos_restantes: number; valido_ate: string }>>([]);
  const [prontuario, setProntuario] = useState<ProntuarioEntry[]>([]);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(true);

  async function carregar() {
    setCarregando(true);
    setErro("");
    try {
      const d = await api<{ pacientes: Paciente[] }>("GET", "/api/owner/pacientes");
      setPacientes(d.pacientes);
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => { carregar(); }, []);

  async function abrirPaciente(p: Paciente) {
    setSelecionado(p);
    setErro("");
    try {
      const pk = await api<{ pacotes: typeof pacotesPaciente }>("GET", `/api/owner/pacientes/${p.id}/pacotes`);
      setPacotesPaciente(pk.pacotes);
      const pr = await api<{ prontuario: ProntuarioEntry[] }>("GET", `/api/owner/pacientes/${p.id}/prontuario`);
      setProntuario(pr.prontuario);
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  const filtro = busca.trim().toLowerCase();
  const lista = filtro
    ? pacientes.filter((p) =>
        p.name.toLowerCase().includes(filtro)
        || p.phone.includes(filtro)
        || String(p.numero).includes(filtro),
      )
    : pacientes;

  if (carregando && pacientes.length === 0 && !erro) {
    return <LoadBusy>Carregando pacientes...</LoadBusy>;
  }

  return (
    <div>
      <h1 style={{ fontSize: 24, margin: "8px 0 4px" }}>Pacientes</h1>
      <p style={{ color: "#57534C", margin: "0 0 12px" }}>Ficha, pacotes e prontuário.</p>
      <input
        class="field"
        placeholder="Buscar por nome, telefone ou número"
        value={busca}
        onInput={(e) => setBusca((e.target as HTMLInputElement).value)}
        style={{ marginBottom: 16 }}
      />
      {erro && <LoadError mensagem={erro} onRetry={carregar} />}
      {lista.map((a) => (
        <button
          key={a.id}
          class="card"
          style={{ display: "block", width: "100%", textAlign: "left", marginBottom: 12, cursor: "pointer" }}
          onClick={() => abrirPaciente(a)}
        >
          <p style={{ margin: 0, fontWeight: 600 }}>
            #{a.numero} · {a.name}
          </p>
          <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>{a.phone}</p>
        </button>
      ))}

      {selecionado && (
        <div class="card" style={{ marginTop: 16 }}>
          <p style={{ margin: 0, fontWeight: 700, fontSize: 18 }}>#{selecionado.numero} · {selecionado.name}</p>
          <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>{selecionado.phone}</p>
          {selecionado.email && (
            <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>{selecionado.email}</p>
          )}

          {(selecionado.alergias || selecionado.observacoes) && (
            <div style={{ marginTop: 16, padding: 12, background: "#FBF0D9", borderRadius: 12 }}>
              <p style={{ margin: 0, fontWeight: 600, fontSize: 14 }}>Atenção clínica</p>
              {selecionado.alergias && (
                <p style={{ margin: "8px 0 0", color: "#78440A", fontSize: 14 }}>
                  <strong>Alergias:</strong> {selecionado.alergias}
                </p>
              )}
              {selecionado.observacoes && (
                <p style={{ margin: "8px 0 0", color: "#4A4640", fontSize: 14 }}>
                  <strong>Observações:</strong> {selecionado.observacoes}
                </p>
              )}
            </div>
          )}

          <h3 style={{ fontSize: 16, margin: "16px 0 8px" }}>Pacotes</h3>
          {pacotesPaciente.length === 0 && <p style={{ color: "#57534C", fontSize: 14 }}>Nenhum pacote ativo.</p>}
          {pacotesPaciente.map((p, i) => (
            <p key={i} style={{ margin: "4px 0", color: "#4A4640", fontSize: 14 }}>
              {p.pacote_nome} · {p.creditos_restantes} sessões · válido até {formatDateInput(p.valido_ate)}
            </p>
          ))}

          <h3 style={{ fontSize: 16, margin: "16px 0 8px" }}>Prontuário</h3>
          {prontuario.length === 0 && <p style={{ color: "#57534C", fontSize: 14 }}>Nenhum registro ainda.</p>}
          {prontuario.map((e) => (
            <div key={e.id} style={{ borderTop: "1px solid #D4CEC2", padding: "10px 0" }}>
              <p style={{ margin: 0, fontWeight: 600, fontSize: 14 }}>{e.procedimento_nome}</p>
              <p style={{ margin: "2px 0", color: "#57534C", fontSize: 13 }}>
                {formatDateInput(e.data_atendimento)} · {e.dentista_nome}
              </p>
              {e.dente_regiao && (
                <p style={{ margin: "2px 0", color: "#4A4640", fontSize: 13 }}>Dente/região: {e.dente_regiao}</p>
              )}
              {e.observacoes && (
                <p style={{ margin: "2px 0", color: "#4A4640", fontSize: 13 }}>{e.observacoes}</p>
              )}
              {e.retorno_data && (
                <p style={{ margin: "2px 0", color: "#12663D", fontSize: 13 }}>Retorno: {formatDateInput(e.retorno_data)}</p>
              )}
            </div>
          ))}

          <button
            style={{ background: "none", border: "none", color: "#12663D", fontWeight: 600, padding: "12px 0 0", cursor: "pointer" }}
            onClick={() => setSelecionado(null)}
          >
            Fechar
          </button>
        </div>
      )}
    </div>
  );
}

function CaixaTab() {
  const [data, setData] = useState(hojeISO());
  const [caixa, setCaixa] = useState<null | {
    total: number; por_forma: Record<string, number>;
    recebimento_por_dentista: Array<{ dentista_id: number; dentista_name: string; total: number; comissao: number; atendimentos: number }>;
    procedimentos: number; sinais: number;
  }>(null);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(true);

  async function carregar(d: string) {
    setCarregando(true);
    setErro("");
    try {
      const c = await api<typeof caixa>("GET", `/api/owner/caixa?data=${d}`);
      setCaixa(c);
    } catch (e) {
      setErro((e as Error).message);
      setCaixa(null);
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => { carregar(data); }, [data]);

  return (
    <div>
      <h1 style={{ fontSize: 24, margin: "8px 0 4px" }}>Caixa</h1>
      <div style={{ marginBottom: 16 }}>
        <DateInput
          value={formatDateInput(data)}
          onChange={(v) => {
            const iso = parseDateInput(v);
            if (iso) setData(iso);
          }}
        />
      </div>
      {carregando && <LoadBusy>Carregando caixa...</LoadBusy>}
      {erro && !carregando && <LoadError mensagem={erro} onRetry={() => carregar(data)} />}
      {caixa && (
        <div>
          <div class="card" style={{ textAlign: "center", marginBottom: 12 }}>
            <p class="font-mono" style={{ margin: 0, fontSize: 32, fontWeight: 700 }}>{formatBRL(caixa.total)}</p>
            <p style={{ margin: 0, color: "#57534C", fontSize: 14 }}>
              {caixa.procedimentos} procedimentos concluídos
            </p>
          </div>
          <h2 style={{ fontSize: 18, margin: "20px 0 12px" }}>Por forma de pagamento</h2>
          {Object.entries(caixa.por_forma).map(([forma, valor]) => (
            <div key={forma} class="card" style={{ marginBottom: 8, display: "flex", justifyContent: "space-between" }}>
              <span style={{ textTransform: "capitalize" }}>{forma}</span>
              <span class="font-mono" style={{ fontWeight: 700 }}>{formatBRL(valor)}</span>
            </div>
          ))}
          {caixa.sinais > 0 && (
            <div class="card" style={{ marginBottom: 8, display: "flex", justifyContent: "space-between" }}>
              <span>Sinais confirmados</span>
              <span class="font-mono" style={{ fontWeight: 700 }}>{formatBRL(caixa.sinais)}</span>
            </div>
          )}
          <h2 style={{ fontSize: 18, margin: "20px 0 12px" }}>Recebimento por dentista</h2>
          {caixa.recebimento_por_dentista.length === 0 && <p style={{ color: "#57534C" }}>Nenhum recebimento neste dia.</p>}
          {caixa.recebimento_por_dentista.map((c) => (
            <div key={c.dentista_id} class="card" style={{ marginBottom: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                <span>{c.dentista_name}</span>
                <span class="font-mono" style={{ fontWeight: 700 }}>{formatBRL(c.total)}</span>
              </div>
              <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 13 }}>
                {c.atendimentos} {c.atendimentos === 1 ? "procedimento" : "procedimentos"}
                {c.comissao > 0 ? ` · comissão ${formatBRL(c.comissao)}` : ""}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
