import { statusPill } from "../lib/format";

export function StatusPill(props: { status: string }) {
  const pill = statusPill(props.status);
  return (
    <span class="pill" style={{ background: pill.bg, color: pill.color }}>
      {pill.label}
    </span>
  );
}
