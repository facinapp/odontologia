/** Tela Pacientes — lista, ficha, criação e edição. */
import { useEffect, useState } from "preact/hooks";
import { api, baixarArquivo, type Paciente, type Pacote, type ProntuarioEntry } from "../api";
import { formatPhone } from "../lib/format";
import { formatDateInput } from "./date-input";
import { EmptyState, PageSkeleton, StateError } from "./page-states";
import { ScreenHeader } from "./screen-header";
import { FeedbackOk } from "./feedback";

type FormPaciente = {
  name: string;
  phone: string;
  email: string;
  alergias: string;
  observacoes: string;
};

const formVazio: FormPaciente = { name: "", phone: "", email: "", alergias: "", observacoes: "" };

export function PacientesView() {
  const [pacientes, setPacientes] = useState<Paciente[]>([]);
  const [pacotesCatalogo, setPacotesCatalogo] = useState<Pacote[]>([]);
  const [busca, setBusca] = useState("");
  const [selecionado, setSelecionado] = useState<Paciente | null>(null);
  const [editando, setEditando] = useState(false);
  const [criando, setCriando] = useState(false);
  const [form, setForm] = useState<FormPaciente>(formVazio);
  const [pacotesPaciente, setPacotesPaciente] = useState<Array<{ pacote_nome: string; creditos_restantes: number; valido_ate: string }>>([]);
  const [prontuario, setProntuario] = useState<ProntuarioEntry[]>([]);
  const [pacoteId, setPacoteId] = useState(0);
  const [erro, setErro] = useState("");
  const [ok, setOk] = useState("");
  const [carregando, setCarregando] = useState(true);

  async function carregar() {
    setCarregando(true);
    setErro("");
    try {
      const [d, pk] = await Promise.all([
        api<{ pacientes: Paciente[] }>("GET", "/api/owner/pacientes"),
        api<{ pacotes: Pacote[] }>("GET", "/api/owner/pacotes"),
      ]);
      setPacientes(d.pacientes);
      setPacotesCatalogo(pk.pacotes.filter((p) => p.ativo));
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => { carregar(); }, []);

  async function abrirPaciente(p: Paciente) {
    setSelecionado(p);
    setEditando(false);
    setCriando(false);
    setErro("");
    setForm({
      name: p.name,
      phone: p.phone,
      email: p.email || "",
      alergias: p.alergias || "",
      observacoes: p.observacoes || "",
    });
    try {
      const pk = await api<{ pacotes: typeof pacotesPaciente }>("GET", `/api/owner/pacientes/${p.id}/pacotes`);
      setPacotesPaciente(pk.pacotes);
      const pr = await api<{ prontuario: ProntuarioEntry[] }>("GET", `/api/owner/pacientes/${p.id}/prontuario`);
      setProntuario(pr.prontuario);
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function salvarNovo() {
    setErro("");
    setOk("");
    try {
      await api("POST", "/api/owner/pacientes", form);
      setCriando(false);
      setForm(formVazio);
      setOk("Paciente cadastrado.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function salvarEdicao() {
    if (!selecionado) return;
    setErro("");
    setOk("");
    try {
      await api("PUT", `/api/owner/pacientes/${selecionado.id}`, form);
      setEditando(false);
      setOk("Ficha atualizada.");
      await carregar();
      const atualizado = { ...selecionado, ...form };
      setSelecionado(atualizado);
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function vincularPacote() {
    if (!selecionado || !pacoteId) return;
    setErro("");
    setOk("");
    try {
      await api("POST", `/api/owner/pacientes/${selecionado.id}/pacote`, { pacote_id: pacoteId });
      setPacoteId(0);
      setOk("Pacote vinculado.");
      await abrirPaciente(selecionado);
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function exportarDados() {
    if (!selecionado) return;
    setErro("");
    setOk("");
    try {
      await baixarArquivo(`/api/owner/pacientes/${selecionado.id}/exportar`, `paciente-${selecionado.numero || selecionado.id}.json`);
      setOk("Arquivo com todos os dados do paciente baixado.");
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function excluirPaciente() {
    if (!selecionado) return;
    const certeza = window.confirm(
      `Excluir ${selecionado.name} e TODOS os registros (agendamentos, prontuário, pacotes)? Não dá para desfazer.`,
    );
    if (!certeza) return;
    setErro("");
    setOk("");
    try {
      await api("DELETE", `/api/owner/pacientes/${selecionado.id}`);
      setSelecionado(null);
      setOk("Paciente e todos os registros excluídos.");
      await carregar();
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
    return <PageSkeleton rows={5} label="Carregando pacientes" />;
  }

  return (
    <div>
      <ScreenHeader
        title="Pacientes"
        subtitle="Ficha, pacotes e prontuário."
        action={
          <button
            class="btn-primary"
            style={{ width: "auto", height: 48, padding: "0 16px" }}
            onClick={() => {
              setCriando(true);
              setSelecionado(null);
              setEditando(false);
              setForm(formVazio);
            }}
          >
            Novo
          </button>
        }
      />

      <input
        class="field"
        placeholder="Buscar por nome, telefone ou número"
        value={busca}
        onInput={(e) => setBusca((e.target as HTMLInputElement).value)}
        style={{ marginBottom: 16 }}
      />

      {erro && <StateError message={erro} onRetry={carregar} />}
      <FeedbackOk message={ok} />

      {criando && (
        <div class="card" style={{ marginBottom: 16 }}>
          <p style={{ margin: "0 0 12px", fontWeight: 600 }}>Novo paciente</p>
          <label class="label">Nome</label>
          <input class="field" value={form.name} onInput={(e) => setForm({ ...form, name: (e.target as HTMLInputElement).value })} />
          <div style={{ marginTop: 12 }}>
            <label class="label">Telefone</label>
            <input class="field" inputMode="tel" value={form.phone} onInput={(e) => setForm({ ...form, phone: formatPhone((e.target as HTMLInputElement).value) })} />
          </div>
          <div style={{ marginTop: 12 }}>
            <label class="label">E-mail (opcional)</label>
            <input class="field" value={form.email} onInput={(e) => setForm({ ...form, email: (e.target as HTMLInputElement).value })} />
          </div>
          <div style={{ marginTop: 12 }}>
            <label class="label">Alergias</label>
            <input class="field" value={form.alergias} onInput={(e) => setForm({ ...form, alergias: (e.target as HTMLInputElement).value })} />
          </div>
          <div style={{ marginTop: 12 }}>
            <label class="label">Observações</label>
            <input class="field" value={form.observacoes} onInput={(e) => setForm({ ...form, observacoes: (e.target as HTMLInputElement).value })} />
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
            <button class="btn-primary" style={{ height: 48 }} disabled={!form.name || !form.phone} onClick={salvarNovo}>Salvar</button>
            <button class="btn-secondary" style={{ height: 48 }} onClick={() => setCriando(false)}>Cancelar</button>
          </div>
        </div>
      )}

      {!carregando && !erro && lista.length === 0 && !criando && (
        <EmptyState
          title="Nenhum paciente ainda"
          description="Cadastre quem já veio ao consultório ou aguarde o primeiro agendamento pela página pública."
          action={<button class="btn-primary" onClick={() => setCriando(true)}>Cadastrar paciente</button>}
        />
      )}

      {!selecionado && lista.map((a) => (
        <button
          key={a.id}
          class="card"
          style={{ display: "block", width: "100%", textAlign: "left", marginBottom: 12, cursor: "pointer", minHeight: 48 }}
          onClick={() => abrirPaciente(a)}
        >
          <p style={{ margin: 0, fontWeight: 600 }}>#{a.numero} · {a.name}</p>
          <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>{a.phone}</p>
        </button>
      ))}

      {selecionado && (
        <div class="card" style={{ marginTop: 8 }}>
          {!editando ? (
            <>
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
              <button class="btn-secondary" style={{ height: 48, marginTop: 12 }} onClick={() => setEditando(true)}>
                Editar ficha
              </button>
            </>
          ) : (
            <div>
              <p style={{ margin: "0 0 12px", fontWeight: 600 }}>Editar ficha</p>
              <label class="label">Nome</label>
              <input class="field" value={form.name} onInput={(e) => setForm({ ...form, name: (e.target as HTMLInputElement).value })} />
              <div style={{ marginTop: 12 }}>
                <label class="label">Telefone</label>
                <input class="field" inputMode="tel" value={form.phone} onInput={(e) => setForm({ ...form, phone: formatPhone((e.target as HTMLInputElement).value) })} />
              </div>
              <div style={{ marginTop: 12 }}>
                <label class="label">E-mail</label>
                <input class="field" value={form.email} onInput={(e) => setForm({ ...form, email: (e.target as HTMLInputElement).value })} />
              </div>
              <div style={{ marginTop: 12 }}>
                <label class="label">Alergias</label>
                <input class="field" value={form.alergias} onInput={(e) => setForm({ ...form, alergias: (e.target as HTMLInputElement).value })} />
              </div>
              <div style={{ marginTop: 12 }}>
                <label class="label">Observações</label>
                <input class="field" value={form.observacoes} onInput={(e) => setForm({ ...form, observacoes: (e.target as HTMLInputElement).value })} />
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
                <button class="btn-primary" style={{ height: 48 }} onClick={salvarEdicao}>Salvar</button>
                <button class="btn-secondary" style={{ height: 48 }} onClick={() => setEditando(false)}>Cancelar</button>
              </div>
            </div>
          )}

          <h3 style={{ fontSize: 16, margin: "16px 0 8px" }}>Pacotes</h3>
          {pacotesPaciente.length === 0 && <p style={{ color: "#57534C", fontSize: 14 }}>Nenhum pacote ativo.</p>}
          {pacotesPaciente.map((p, i) => (
            <p key={i} style={{ margin: "4px 0", color: "#4A4640", fontSize: 14 }}>
              {p.pacote_nome} · {p.creditos_restantes} sessões · válido até {formatDateInput(p.valido_ate)}
            </p>
          ))}
          {pacotesCatalogo.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <label class="label">Vincular pacote</label>
              <select class="field" value={pacoteId} onChange={(e) => setPacoteId(Number((e.target as HTMLSelectElement).value))}>
                <option value={0}>Escolha...</option>
                {pacotesCatalogo.map((p) => <option key={p.id} value={p.id}>{p.nome}</option>)}
              </select>
              <button class="btn-secondary" style={{ height: 48, marginTop: 8 }} disabled={!pacoteId} onClick={vincularPacote}>
                Vincular
              </button>
            </div>
          )}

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

          <h3 style={{ fontSize: 16, margin: "16px 0 8px" }}>Dados do paciente (LGPD)</h3>
          <p style={{ color: "#57534C", fontSize: 13, margin: "0 0 8px" }}>
            Quando o paciente pedir, entregue a cópia dos dados ou exclua tudo.
          </p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button class="btn-secondary" style={{ height: 48 }} onClick={exportarDados}>Baixar dados (JSON)</button>
            <button class="btn-secondary" style={{ height: 48, color: "#A23B2A" }} onClick={excluirPaciente}>Excluir paciente</button>
          </div>

          <button
            style={{ background: "none", border: "none", color: "#12663D", fontWeight: 600, padding: "16px 0 0", cursor: "pointer", minHeight: 48 }}
            onClick={() => setSelecionado(null)}
          >
            Voltar à lista
          </button>
        </div>
      )}
    </div>
  );
}
