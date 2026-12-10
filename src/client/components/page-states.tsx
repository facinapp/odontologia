/**
 * Estados de tela compartilhados: vazio (orientação + ação),
 * carregando (esqueleto) e erro (com tentar de novo).
 */
import type { ComponentChildren } from "preact";

export function EmptyState(props: {
  title: string;
  description?: string;
  action?: ComponentChildren;
}) {
  return (
    <div class="empty-state">
      <p class="empty-state-title">{props.title}</p>
      {props.description && <p class="empty-state-desc">{props.description}</p>}
      {props.action && <div class="empty-state-action">{props.action}</div>}
    </div>
  );
}

export function PageSkeleton(props: { rows?: number; label?: string }) {
  const rows = props.rows ?? 4;
  return (
    <div class="page-skeleton" aria-busy="true" aria-label={props.label ?? "Carregando"}>
      <div class="skel skel-title" />
      <div class="skel skel-bar" />
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} class="skel skel-card" />
      ))}
    </div>
  );
}

export function StateError(props: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" class="state-error">
      <p style={{ margin: "0 0 12px" }}>{props.message}</p>
      {props.onRetry && (
        <button type="button" class="btn-secondary" style={{ height: 48 }} onClick={props.onRetry}>
          Tentar de novo
        </button>
      )}
    </div>
  );
}

/** Compatível com o uso antigo em load-state. */
export function LoadError(props: { mensagem: string; onRetry: () => void }) {
  return <StateError message={props.mensagem} onRetry={props.onRetry} />;
}

export function LoadBusy(props: { children?: ComponentChildren }) {
  return <PageSkeleton rows={3} label={typeof props.children === "string" ? props.children : "Carregando"} />;
}
