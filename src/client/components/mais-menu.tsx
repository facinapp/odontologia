/** Menu Mais — todos os módulos com nome próprio. */
export type AbaPainel =
  | "hoje"
  | "agenda"
  | "pacientes"
  | "caixa"
  | "procedimentos"
  | "dentistas"
  | "pacotes"
  | "lembretes"
  | "mensagens"
  | "ajustes"
  | "plano";

const MODULOS: Array<{ id: AbaPainel; nome: string; desc: string }> = [
  { id: "hoje", nome: "Hoje", desc: "Dia e confirmações" },
  { id: "agenda", nome: "Agenda", desc: "Consultas abertas" },
  { id: "pacientes", nome: "Pacientes", desc: "Ficha e prontuário" },
  { id: "procedimentos", nome: "Procedimentos", desc: "Preço e duração" },
  { id: "dentistas", nome: "Dentistas", desc: "Equipe e comissão" },
  { id: "pacotes", nome: "Pacotes", desc: "Sessões e validade" },
  { id: "caixa", nome: "Caixa", desc: "Receita do dia" },
  { id: "lembretes", nome: "Lembretes", desc: "Fila do WhatsApp" },
  { id: "mensagens", nome: "Mensagens", desc: "Avisos manuais" },
  { id: "ajustes", nome: "Ajustes", desc: "Horários e sinal" },
  { id: "plano", nome: "Plano", desc: "Uso do mês" },
];

export function MaisMenu(props: {
  open: boolean;
  onClose: () => void;
  onSelect: (aba: AbaPainel) => void;
  onSair: () => void;
}) {
  if (!props.open) return null;
  return (
    <>
      <div class="mais-sheet-backdrop" onClick={props.onClose} />
      <div class="mais-sheet" role="dialog" aria-label="Mais módulos">
        <div class="mais-handle" />
        <p style={{ margin: "0 0 12px", fontWeight: 700, fontSize: 18 }}>Mais</p>
        <div class="mais-grid">
          {MODULOS.map((m) => (
            <button
              key={m.id}
              type="button"
              class="mais-item"
              onClick={() => {
                props.onSelect(m.id);
                props.onClose();
              }}
            >
              {m.nome}
              <span>{m.desc}</span>
            </button>
          ))}
        </div>
        <button
          class="btn-secondary"
          style={{ marginTop: 16, height: 48 }}
          onClick={() => {
            props.onSair();
            props.onClose();
          }}
        >
          Sair do painel
        </button>
      </div>
    </>
  );
}

export { MODULOS };
