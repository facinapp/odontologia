import type { ComponentChildren } from "preact";

export function ScreenHeader(props: {
  title: string;
  subtitle?: string;
  action?: ComponentChildren;
}) {
  return (
    <header class="screen-header">
      <div>
        <h1 class="screen-title">{props.title}</h1>
        {props.subtitle && <p class="screen-subtitle">{props.subtitle}</p>}
      </div>
      {props.action}
    </header>
  );
}
