/** Estado de carregamento: spinner, erro com tentar de novo, ou conteúdo. */
import type { ComponentChildren } from "preact";

export function LoadError(props: { mensagem: string; onRetry: () => void }) {
  return (
    <div
      style={{
        color: "#8B1D1D",
        background: "#FBE6E4",
        border: "1px solid #C8524B",
        borderRadius: 12,
        padding: 16,
        margin: "8px 0 16px",
      }}
    >
      <p style={{ margin: "0 0 12px" }}>{props.mensagem}</p>
      <button
        class="btn-secondary"
        style={{ height: 44 }}
        type="button"
        onClick={props.onRetry}
      >
        Tentar de novo
      </button>
    </div>
  );
}

export function LoadBusy(props: { children?: ComponentChildren }) {
  return (
    <p style={{ color: "#57534C", margin: "8px 0" }}>
      {props.children ?? "Carregando..."}
    </p>
  );
}
