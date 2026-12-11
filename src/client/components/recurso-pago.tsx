/** Cartão de recurso do plano pago, no lugar do conteúdo travado. */
export function RecursoPago(props: {
  titulo: string;
  descricao: string;
  onVerPlano?: () => void;
}) {
  return (
    <div class="recurso-pago">
      <span class="recurso-pago-selo">Plano pago</span>
      <p class="recurso-pago-titulo">{props.titulo}</p>
      <p class="recurso-pago-desc">{props.descricao}</p>
      {props.onVerPlano && (
        <button type="button" class="btn-secondary" style={{ height: 48, marginTop: 12 }} onClick={props.onVerPlano}>
          Ver o que o plano pago inclui
        </button>
      )}
    </div>
  );
}
