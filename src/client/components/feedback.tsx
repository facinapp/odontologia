export function FeedbackOk(props: { message: string }) {
  if (!props.message) return null;
  return (
    <p class="feedback-ok" role="status">{props.message}</p>
  );
}

export function FeedbackWarn(props: { message: string }) {
  if (!props.message) return null;
  return (
    <p class="feedback-warn" role="status">{props.message}</p>
  );
}
