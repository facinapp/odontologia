/** Landing do consultório — hero com identidade, horários e endereço. */
import { useEffect, useState } from "preact/hooks";
import { api, type Procedimento, type Dentista } from "../api";
import { formatBRL, DIAS_CURTOS } from "../lib/format";
import { EmptyState, PageSkeleton, StateError } from "../components/page-states";
import { MarcaFacin } from "../components/marca-facin";

type HorarioDia = { aberto: boolean; inicio: string; fim: string };

const HERO_IMG =
  "https://images.unsplash.com/photo-1629909613654-28e377c37b09?auto=format&fit=crop&w=1200&q=80";

function resumoHorarios(horarios: Record<string, HorarioDia> | undefined): string {
  if (!horarios) return "";
  const abertos = Object.entries(horarios)
    .filter(([, h]) => h?.aberto)
    .map(([d, h]) => `${DIAS_CURTOS[Number(d)]} ${h.inicio}–${h.fim}`);
  if (abertos.length === 0) return "Horários sob consulta";
  if (abertos.length <= 3) return abertos.join(" · ");
  return `${abertos.slice(0, 3).join(" · ")} e mais`;
}

export function Landing() {
  const [nome, setNome] = useState("");
  const [endereco, setEndereco] = useState("");
  const [whatsapp, setWhatsapp] = useState("");
  const [marca, setMarca] = useState("");
  const [horariosTexto, setHorariosTexto] = useState("");
  const [procedimentos, setProcedimentos] = useState<Procedimento[]>([]);
  const [dentistas, setDentistas] = useState<Dentista[]>([]);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(true);

  async function carregar() {
    setCarregando(true);
    setErro("");
    try {
      const [loja, procs, dents] = await Promise.all([
        api<{
          nome: string;
          endereco?: string;
          whatsapp?: string;
          horarios?: Record<string, HorarioDia>;
          marca_atribuicao?: string;
        }>("GET", "/api/public/loja"),
        api<{ procedimentos: Procedimento[] }>("GET", "/api/public/procedimentos"),
        api<{ dentistas: Dentista[] }>("GET", "/api/public/dentistas"),
      ]);
      setNome(loja.nome || "");
      setEndereco(loja.endereco || "");
      setWhatsapp(loja.whatsapp || "");
      setMarca(loja.marca_atribuicao ?? "");
      setHorariosTexto(resumoHorarios(loja.horarios));
      setProcedimentos(procs.procedimentos);
      setDentistas(dents.dentistas);
    } catch (e) {
      setErro((e as Error).message || "Não foi possível carregar a página.");
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => { carregar(); }, []);

  return (
    <div style={{ maxWidth: 480, margin: "0 auto", padding: "20px", overflowX: "hidden" }}>
      <section class="landing-hero" aria-label="Apresentação do consultório">
        <img
          src={HERO_IMG}
          alt="Consultório odontológico"
          width={1200}
          height={800}
          loading="eager"
        />
        <div class="landing-hero-scrim" />
        <div class="landing-hero-copy">
          {marca && <p class="brand">facin</p>}
          <h1>{nome || "Seu consultório"}</h1>
        </div>
      </section>

      <p style={{ margin: "0 0 16px", color: "#4A4640", fontSize: 17, lineHeight: 1.45 }}>
        Escolha o procedimento, o dentista e o horário. Sem aplicativo, sem cadastro longo.
      </p>

      {(endereco || horariosTexto || whatsapp) && (
        <div class="landing-meta">
          {endereco && <p style={{ margin: 0 }}><strong>Endereço</strong> · {endereco}</p>}
          {horariosTexto && <p style={{ margin: 0 }}><strong>Horários</strong> · {horariosTexto}</p>}
          {whatsapp && <p style={{ margin: 0 }}><strong>WhatsApp</strong> · {whatsapp}</p>}
        </div>
      )}

      <a href="/agendar" class="btn-primary" style={{ textDecoration: "none", margin: "8px 0 12px" }}>
        Agendar consulta
      </a>
      <a href="/agendar?ver=1" class="btn-secondary" style={{ textDecoration: "none", marginBottom: 20 }}>
        Ver ou cancelar consulta
      </a>

      {carregando && <PageSkeleton rows={3} label="Carregando" />}
      {erro && !carregando && <StateError message={erro} onRetry={carregar} />}

      <h2 style={{ fontSize: 20, margin: "28px 0 12px" }}>Procedimentos</h2>
      {!carregando && !erro && procedimentos.length === 0 && (
        <EmptyState title="Nenhum procedimento cadastrado ainda" description="O consultório ainda está montando a lista." />
      )}
      {procedimentos.map((proc) => (
        <div key={proc.id} class="card" style={{ marginBottom: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
            <div>
              <p style={{ margin: 0, fontWeight: 600, fontSize: 17 }}>{proc.name}</p>
              {proc.description && (
                <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>{proc.description}</p>
              )}
              <p style={{ margin: "8px 0 0", color: "#57534C", fontSize: 14 }}>
                {proc.duration} min
              </p>
            </div>
            <p class="font-mono" style={{ margin: 0, fontWeight: 700, whiteSpace: "nowrap" }}>
              {formatBRL(proc.price)}
            </p>
          </div>
        </div>
      ))}

      <h2 style={{ fontSize: 20, margin: "28px 0 12px" }}>Dentistas</h2>
      {!carregando && !erro && dentistas.length === 0 && (
        <EmptyState title="Equipe em cadastro" description="Em breve os dentistas aparecem aqui." />
      )}
      {dentistas.map((dent) => (
        <div key={dent.id} class="card" style={{ marginBottom: 12 }}>
          <p style={{ margin: 0, fontWeight: 600 }}>{dent.name}</p>
          <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
            {dent.title}{dent.cro ? ` · CRO ${dent.cro}` : ""}
          </p>
        </div>
      ))}

      <div class="card" style={{ marginTop: 28, background: "#E3F1EA", border: "none" }}>
        <p style={{ margin: 0, fontWeight: 600 }}>O preço já está na tela.</p>
        <p style={{ margin: "6px 0 0", color: "#4A4640", fontSize: 15 }}>
          Cada procedimento mostra o valor. Você agenda sabendo quanto custa.
        </p>
      </div>

      <footer style={{ marginTop: 32, paddingTop: 16, borderTop: "1px solid #D4CEC2", color: "#57534C", fontSize: 14 }}>
        <MarcaFacin texto={marca} />
        <p style={{ margin: "8px 0 0" }}>
          <a href="/privacidade" style={{ color: "#12663D" }}>Política de Privacidade</a>
          {" · "}
          <a href="/painel" style={{ color: "#12663D" }}>Painel do dono</a>
        </p>
      </footer>
    </div>
  );
}
