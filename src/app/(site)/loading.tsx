export default function Loading() {
  return (
    <section className="library" aria-busy="true">
      <p className="loading-note" aria-live="polite">
        正在整理片库…
      </p>
    </section>
  );
}
