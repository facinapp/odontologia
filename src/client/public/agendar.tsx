/** Agenda pública em 3 passos: procedimento, horário, dados do paciente. */
import { useEffect, useState } from "preact/hooks";
import { api, type Procedimento, type Dentista, type Agendamento } from "../api";
import { LoadBusy, LoadError } from "../components/load-state";
import { MarcaFacin } from "../components/marca-facin";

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

function formatDate(value: string): string {
  const d = value.replace(/\D/g, "").slice(0, 8);
  if (d.length === 0) return "";
  if (d.length <= 2) return d;
  if (d.length <= 4) return `${d.slice(0, 2)}/${d.slice(2)}`;
  return `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`;
}

function parseDateBR(value: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value.trim());
  if (!m) return null;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

function formatISODateBR(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return iso;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

interface Slot {
  hora: string;
  dentistas: { id: number; name: string }[];
}

function tenantQs(tenantParam: string, leading = "?"): string {
  if (!tenantParam) return "";
  return `${leading}tenant=${encodeURIComponent(tenantParam)}`;
}

export function Agendar() {
  const params = new URLSearchParams(window.location.search);
  const tenantParam = params.get("tenant") ?? "";
  const verParam = params.get("ver") === "1";
  const [passo, setPasso] = useState(verParam ? 0 : 1);
  const [procedimentos, setProcedimentos] = useState<Procedimento[]>([]);
  const [dentistas, setDentistas] = useState<Dentista[]>([]);
  const [lojaNome, setLojaNome] = useState("");
  const [marca, setMarca] = useState("");
  const [procedimentoId, setProcedimentoId] = useState(0);
  const [dentistaId, setDentistaId] = useState(0);
  const [data, setData] = useState("");
  const [slots, setSlots] = useState<Slot[]>([]);
  const [hora, setHora] = useState("");
  const [nome, setNome] = useState("");
  const [telefone, setTelefone] = useState("");
  const [codigo, setCodigo] = useState("");
  const [buscou, setBuscou] = useState(false);
  const [email, setEmail] = useState("");
  const [observacoes, setObservacoes] = useState("");
  const [termo, setTermo] = useState(false);
  const [erro, setErro] = useState("");
  const [erroCarga, setErroCarga] = useState("");
  const [carregando, setCarregando] = useState(false);
  const [carregandoTela, setCarregandoTela] = useState(true);
  const [meus, setMeus] = useState<Agendamento[]>([]);
  const [sucesso, setSucesso] = useState<null | {
    identifier: string;
    credito_origem: string;
    total: number;
    sinal_valor: number;
    pix_payload: string;
    booking: Agendamento | null;
    telefone: string;
  }>(null);

  const qs = tenantQs(tenantParam);
  const tenantSuffix = tenantParam ? `&tenant=${encodeURIComponent(tenantParam)}` : "";
  const pathQs = tenantParam ? `?tenant=${encodeURIComponent(tenantParam)}` : "";

  async function carregarCatalogo() {
    setCarregandoTela(true);
    setErroCarga("");
    try {
      const [loja, procs, dents] = await Promise.all([
        api<{ nome: string; marca_atribuicao?: string }>("GET", `/api/public/loja${qs}`),
        api<{ procedimentos: Procedimento[] }>("GET", `/api/public/procedimentos${qs}`),
        api<{ dentistas: Dentista[] }>("GET", `/api/public/dentistas${qs}`),
      ]);
      setLojaNome(loja.nome || "");
      setMarca(loja.marca_atribuicao ?? "");
      setProcedimentos(procs.procedimentos);
      setDentistas(dents.dentistas);
    } catch (e) {
      setErroCarga((e as Error).message || "Não foi possível carregar o catálogo.");
    } finally {
      setCarregandoTela(false);
    }
  }

  useEffect(() => {
    carregarCatalogo();
  }, []);

  async function buscarHorarios(procId: number, dentId: number, dataBR: string) {
    const iso = parseDateBR(dataBR);
    if (!iso) return;
    setCarregando(true);
    setErro("");
    try {
      const d = await api<{ horarios: Slot[] }>(
        "GET",
        `/api/public/disponibilidade?procedimento_id=${procId}&dentista_id=${dentId}&data=${iso}${tenantSuffix}`,
      );
      setSlots(d.horarios);
    } catch (e) {
      setErro((e as Error).message);
      setSlots([]);
    } finally {
      setCarregando(false);
    }
  }

  function escolherProcedimento(id: number) {
    setProcedimentoId(id);
    setHora("");
    setSlots([]);
    setPasso(2);
  }

  function escolherHorario(slot: Slot) {
    setHora(slot.hora);
    if (dentistaId === 0 && slot.dentistas.length === 1) {
      setDentistaId(slot.dentistas[0].id);
    }
  }

  async function confirmar() {
    setErro("");
    setCarregando(true);
    try {
      const iso = parseDateBR(data);
      if (!iso) throw new Error("Data inválida.");
      if (dentistaId === 0) throw new Error("Escolha o dentista para este horário.");
      const d = await api<{
        identifier: string;
        credito_origem: string;
        total: number;
        sinal_valor: number;
        pix_payload: string;
        booking: Agendamento | null;
      }>("POST", `/api/public/agendamentos${qs}`, {
        nome,
        telefone,
        email: email.trim() || undefined,
        procedimento_id: procedimentoId,
        dentista_id: dentistaId,
        data: iso,
        hora,
        observacoes,
        termo_aceito: termo,
      });
      setSucesso({ ...d, telefone });
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setCarregando(false);
    }
  }

  async function buscarMeus(tel = telefone, cod = codigo) {
    setErro("");
    setCarregando(true);
    try {
      const d = await api<{ agendamentos: Agendamento[] }>(
        "GET",
        `/api/public/meus-agendamentos?telefone=${encodeURIComponent(tel)}&codigo=${encodeURIComponent(cod.trim())}${tenantSuffix}`,
      );
      setMeus(d.agendamentos);
      setBuscou(true);
    } catch (e) {
      setErro((e as Error).message);
      setMeus([]);
    } finally {
      setCarregando(false);
    }
  }

  async function cancelarPublico(identifier: string) {
    setErro("");
    setCarregando(true);
    try {
      await api("POST", `/api/public/agendamentos/${encodeURIComponent(identifier)}/cancelar${qs}`, {
        telefone,
      });
      await buscarMeus();
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setCarregando(false);
    }
  }

  const procedimento = procedimentos.find((p) => p.id === procedimentoId);
  const dentista = dentistas.find((d) => d.id === dentistaId);
  const slotAtual = slots.find((s) => s.hora === hora);
  const homeHref = tenantParam ? `/p/${encodeURIComponent(tenantParam)}` : "/";

  if (sucesso) {
    return (
      <div style={{ maxWidth: 480, margin: "0 auto", padding: "20px" }}>
        <p style={{ fontWeight: 700, fontSize: 28, color: "#12663D", margin: "24px 0 8px" }}>{marca ? "facin" : lojaNome}</p>
        <h1 style={{ fontSize: 28, margin: "0 0 8px" }}>Consulta marcada</h1>
        <p style={{ color: "#4A4640", fontSize: 17 }}>
          Seu horário está reservado. O consultório confirma por WhatsApp.
        </p>
        <div class="card" style={{ marginTop: 20 }}>
          <p style={{ margin: 0, color: "#57534C", fontSize: 14 }}>Seu código (guarde: com ele e o telefone você vê ou cancela a consulta)</p>
          <p class="font-mono" style={{ margin: "4px 0 0", fontSize: 24, fontWeight: 700 }}>{sucesso.identifier}</p>
          {sucesso.booking && (
            <p style={{ margin: "12px 0 0", color: "#4A4640" }}>
              {sucesso.booking.procedimento_name} com {sucesso.booking.dentista_name},{" "}
              {formatISODateBR(sucesso.booking.scheduled_date)} às {sucesso.booking.start_time}
            </p>
          )}
          <p style={{ margin: "8px 0 0", color: "#4A4640" }}>
            {sucesso.credito_origem === "pacote" && "Pago com crédito do seu pacote de sessões."}
            {sucesso.credito_origem === "avulso" && `Total: ${formatBRL(sucesso.total)}. Pague no consultório. Se você tem pacote de sessões, o consultório aplica o crédito na consulta.`}
            {sucesso.credito_origem !== "pacote" && sucesso.credito_origem !== "avulso" && sucesso.credito_origem && (
              <>Origem: {sucesso.credito_origem}</>
            )}
          </p>
        </div>
        {sucesso.pix_payload && (
          <div class="card" style={{ marginTop: 12 }}>
            <p style={{ margin: 0, fontWeight: 600 }}>Sinal via Pix: {formatBRL(sucesso.sinal_valor)}</p>
            <p style={{ margin: "6px 0 0", color: "#4A4640", fontSize: 14 }}>
              Copie o código e pague no aplicativo do seu banco.
            </p>
            <p class="font-mono" style={{ margin: "12px 0 0", fontSize: 12, wordBreak: "break-all", color: "#57534C" }}>
              {sucesso.pix_payload}
            </p>
            <button
              class="btn-secondary"
              style={{ marginTop: 12 }}
              onClick={() => navigator.clipboard?.writeText(sucesso.pix_payload)}
            >
              Copiar código Pix
            </button>
          </div>
        )}
        <button
          class="btn-secondary"
          style={{ marginTop: 16 }}
          onClick={async () => {
            const tel = sucesso.telefone;
            const cod = sucesso.identifier;
            setTelefone(tel);
            setCodigo(cod);
            setSucesso(null);
            setPasso(0);
            await buscarMeus(tel, cod);
          }}
        >
          Ver ou cancelar esta consulta
        </button>
        <a href={`/agendar${pathQs}`} class="btn-primary" style={{ textDecoration: "none", marginTop: 12 }}>
          Agendar outra consulta
        </a>
        <p style={{ marginTop: 16, textAlign: "center" }}>
          <a href={homeHref} style={{ color: "#12663D" }}>Voltar para a página do consultório</a>
        </p>
        <MarcaFacin texto={marca} />
      </div>
    );
  }

  if (carregandoTela) {
    return (
      <div style={{ maxWidth: 480, margin: "0 auto", padding: "20px" }}>
        <LoadBusy>Carregando agenda...</LoadBusy>
      </div>
    );
  }

  if (erroCarga) {
    return (
      <div style={{ maxWidth: 480, margin: "0 auto", padding: "20px" }}>
        <LoadError mensagem={erroCarga} onRetry={carregarCatalogo} />
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 480, margin: "0 auto", padding: "20px" }}>
      {marca && <p style={{ fontWeight: 700, fontSize: 28, color: "#12663D", margin: "24px 0 4px" }}>facin</p>}
      {!marca && <div style={{ height: 24 }} />}
      <h1 style={{ fontSize: 28, margin: "0 0 4px" }}>
        {passo === 0 ? "Suas consultas" : "Agende sua consulta"}
      </h1>
      <p style={{ color: "#57534C", margin: "0 0 20px" }}>
        {lojaNome ? `${lojaNome}. ` : ""}
        {passo === 0 && "Informe o telefone e o código da consulta para ver ou cancelar."}
        {passo === 1 && "1. Procedimento"}
        {passo === 2 && "2. Horário"}
        {passo === 3 && "3. Seus dados"}
      </p>

      {erro && (
        <p style={{ color: "#8B1D1D", background: "#FBE6E4", border: "1px solid #C8524B", borderRadius: 12, padding: 12 }}>
          {erro}
        </p>
      )}

      {passo === 0 && (
        <div>
          <label class="label" htmlFor="tel-meus">Telefone com DDD</label>
          <input
            id="tel-meus"
            class="field"
            inputMode="tel"
            placeholder="(00) 00000-0000"
            value={telefone}
            onInput={(e) => setTelefone(formatPhone((e.target as HTMLInputElement).value))}
          />
          <label class="label" htmlFor="codigo-meus" style={{ marginTop: 12 }}>Código da consulta</label>
          <input
            id="codigo-meus"
            class="field"
            placeholder="AGD-..."
            autoCapitalize="characters"
            value={codigo}
            onInput={(e) => setCodigo((e.target as HTMLInputElement).value.toUpperCase())}
          />
          <p style={{ color: "#57534C", fontSize: 14, margin: "6px 0 0" }}>
            O código aparece na tela de confirmação do agendamento. Sem ele, fale com o consultório.
          </p>
          <button class="btn-primary" style={{ marginTop: 16 }} disabled={carregando || !telefone || !codigo.trim()} onClick={() => buscarMeus()}>
            {carregando ? "Buscando..." : "Ver consulta"}
          </button>
          {buscou && meus.length === 0 && !carregando && (
            <p style={{ color: "#57534C", marginTop: 16 }}>Nenhuma consulta com este telefone e código.</p>
          )}
          {meus.map((b) => (
            <div key={b.identifier} class="card" style={{ marginTop: 12 }}>
              <p style={{ margin: 0, fontWeight: 600 }}>{b.procedimento_name}</p>
              <p style={{ margin: "6px 0 0", color: "#4A4640", fontSize: 14 }}>
                {formatISODateBR(b.scheduled_date)} às {b.start_time}{b.dentista_name ? ` · ${b.dentista_name}` : ""}
              </p>
              <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 13 }}>
                Código {b.identifier} · {b.status}
              </p>
              {(b.status === "agendado" || b.status === "confirmado") && (
                <button
                  class="btn-secondary"
                  style={{ marginTop: 12, height: 44 }}
                  disabled={carregando}
                  onClick={() => cancelarPublico(b.identifier)}
                >
                  Cancelar consulta
                </button>
              )}
            </div>
          ))}
          <button
            style={{ background: "none", border: "none", color: "#12663D", fontWeight: 600, marginTop: 20, cursor: "pointer", width: "100%" }}
            onClick={() => setPasso(1)}
          >
            Agendar nova consulta
          </button>
        </div>
      )}

      {passo === 1 && (
        <div>
          <p style={{ color: "#4A4640" }}>Qual procedimento você precisa?</p>
          {procedimentos.length === 0 && (
            <p style={{ color: "#57534C" }}>Nenhum procedimento disponível neste consultório.</p>
          )}
          {procedimentos.map((p) => (
            <button
              key={p.id}
              class="card"
              style={{ display: "block", width: "100%", textAlign: "left", marginBottom: 12, cursor: "pointer" }}
              onClick={() => escolherProcedimento(p.id)}
            >
              <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                <div>
                  <p style={{ margin: 0, fontWeight: 600, fontSize: 17 }}>{p.name}</p>
                  {p.description && (
                    <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>{p.description}</p>
                  )}
                  <p style={{ margin: "8px 0 0", color: "#57534C", fontSize: 14 }}>{p.duration} min</p>
                </div>
                <p class="font-mono" style={{ margin: 0, fontWeight: 700, whiteSpace: "nowrap" }}>{formatBRL(p.price)}</p>
              </div>
            </button>
          ))}
          <button
            style={{ background: "none", border: "none", color: "#12663D", fontWeight: 600, marginTop: 8, cursor: "pointer", width: "100%" }}
            onClick={() => setPasso(0)}
          >
            Ver ou cancelar consulta
          </button>
        </div>
      )}

      {passo === 2 && procedimento && (
        <div>
          <div class="card" style={{ marginBottom: 16 }}>
            <p style={{ margin: 0, fontWeight: 600 }}>{procedimento.name}</p>
            <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
              {procedimento.duration} min · {formatBRL(procedimento.price)}
            </p>
            <button
              style={{ background: "none", border: "none", color: "#12663D", fontWeight: 600, padding: "8px 0 0", cursor: "pointer" }}
              onClick={() => setPasso(1)}
            >
              Trocar de procedimento
            </button>
          </div>

          <label class="label" htmlFor="dentista">Dentista</label>
          <select
            id="dentista"
            class="field"
            value={dentistaId}
            onChange={(e) => {
              const id = Number((e.target as HTMLSelectElement).value);
              setDentistaId(id);
              setHora("");
              if (data) buscarHorarios(procedimentoId, id, data);
            }}
          >
            <option value={0}>Qualquer dentista</option>
            {dentistas.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}{d.cro ? ` · CRO ${d.cro}` : ""} · {d.title}
              </option>
            ))}
          </select>

          <div style={{ marginTop: 16 }}>
            <label class="label" htmlFor="data">Data</label>
            <input
              id="data"
              class="field"
              inputMode="numeric"
              placeholder="DD/MM/AAAA"
              value={data}
              onInput={(e) => {
                const v = formatDate((e.target as HTMLInputElement).value);
                setData(v);
                setHora("");
                if (v.length === 10) buscarHorarios(procedimentoId, dentistaId, v);
              }}
            />
          </div>

          {carregando && <p style={{ color: "#57534C" }}>Buscando horários...</p>}
          {slots.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <p class="label">Horários livres</p>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {slots.map((s) => (
                  <button
                    key={s.hora}
                    class="font-mono"
                    style={{
                      height: 52, minWidth: 88, borderRadius: 12, cursor: "pointer",
                      border: hora === s.hora ? "2px solid #12663D" : "1px solid #B5AEA0",
                      background: hora === s.hora ? "#E3F1EA" : "#FAF8F4",
                      fontWeight: 600, fontSize: 15, padding: "8px 12px",
                    }}
                    onClick={() => escolherHorario(s)}
                  >
                    {s.hora}
                  </button>
                ))}
              </div>
            </div>
          )}
          {hora && dentistaId === 0 && slotAtual && slotAtual.dentistas.length > 1 && (
            <div style={{ marginTop: 16 }}>
              <label class="label" htmlFor="dent-slot">Dentista neste horário</label>
              <select
                id="dent-slot"
                class="field"
                value={dentistaId}
                onChange={(e) => setDentistaId(Number((e.target as HTMLSelectElement).value))}
              >
                <option value={0}>Escolha...</option>
                {slotAtual.dentistas.map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </select>
            </div>
          )}
          {data.length === 10 && !carregando && slots.length === 0 && (
            <p style={{ color: "#57534C" }}>Sem horário livre neste dia. Tente outra data.</p>
          )}

          <button
            class="btn-primary"
            style={{ marginTop: 20 }}
            disabled={!hora || (dentistaId === 0 && (!slotAtual || slotAtual.dentistas.length !== 1))}
            onClick={() => setPasso(3)}
          >
            Continuar
          </button>
        </div>
      )}

      {passo === 3 && procedimento && (
        <div>
          <div class="card" style={{ marginBottom: 16 }}>
            <p style={{ margin: 0, fontWeight: 600 }}>
              {procedimento.name}{dentista ? ` com ${dentista.name}` : ""}
            </p>
            <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
              {formatISODateBR(parseDateBR(data) ?? "")} às {hora} · {formatBRL(procedimento.price)}
            </p>
            <button
              style={{ background: "none", border: "none", color: "#12663D", fontWeight: 600, padding: "8px 0 0", cursor: "pointer" }}
              onClick={() => setPasso(2)}
            >
              Trocar o horário
            </button>
          </div>

          <label class="label" htmlFor="nome">Nome do paciente</label>
          <input
            id="nome"
            class="field"
            placeholder="Nome completo"
            value={nome}
            onInput={(e) => setNome((e.target as HTMLInputElement).value)}
          />

          <div style={{ marginTop: 16 }}>
            <label class="label" htmlFor="telefone">Telefone com DDD</label>
            <input
              id="telefone"
              class="field"
              inputMode="tel"
              placeholder="(00) 00000-0000"
              value={telefone}
              onInput={(e) => setTelefone(formatPhone((e.target as HTMLInputElement).value))}
            />
          </div>

          <div style={{ marginTop: 16 }}>
            <label class="label" htmlFor="email">E-mail (opcional)</label>
            <input
              id="email"
              class="field"
              inputMode="email"
              placeholder="você@exemplo.com"
              value={email}
              onInput={(e) => setEmail((e.target as HTMLInputElement).value)}
            />
          </div>

          <div style={{ marginTop: 16 }}>
            <label class="label" htmlFor="obs">Observações (opcional)</label>
            <input
              id="obs"
              class="field"
              placeholder="Alergias, medicamentos, dor ou pedido especial"
              value={observacoes}
              onInput={(e) => setObservacoes((e.target as HTMLInputElement).value)}
            />
          </div>

          <label style={{ display: "flex", gap: 10, marginTop: 20, alignItems: "flex-start", cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={termo}
              onChange={(e) => setTermo((e.target as HTMLInputElement).checked)}
              style={{ width: 20, height: 20, marginTop: 2, accentColor: "#12663D" }}
            />
            <span style={{ fontSize: 14, color: "#4A4640" }}>
              Li e aceito o termo: informo ao dentista qualquer alergia, condição de saúde ou medicamento
              em uso antes do atendimento, e autorizo o consultório a guardar meus dados de saúde
              (prontuário) para o meu atendimento, como explica a{" "}
              <a href="/privacidade" target="_blank" rel="noopener" style={{ color: "#12663D" }}>política de privacidade</a>.
            </span>
          </label>

          <button class="btn-primary" style={{ marginTop: 20 }} disabled={carregando || !termo || !nome || !telefone} onClick={confirmar}>
            {carregando ? "Confirmando..." : "Confirmar agendamento"}
          </button>
        </div>
      )}

      <p style={{ marginTop: 24, textAlign: "center", color: "#57534C", fontSize: 14 }}>
        <a href={homeHref} style={{ color: "#12663D" }}>Voltar para a página do consultório</a>
      </p>
      <MarcaFacin texto={marca} />
    </div>
  );
}
