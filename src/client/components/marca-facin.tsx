/** Linha de atribuição do plano grátis. Some no plano pago (texto vazio). */
export function MarcaFacin(props: { texto: string }) {
  if (!props.texto) return null;
  return (
    <a class="marca-facin" href="https://odontologia.facin.app" target="_blank" rel="noreferrer">
      <span class="marca-facin-dot" aria-hidden="true" />
      {props.texto}
    </a>
  );
}
