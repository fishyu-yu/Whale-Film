export default function Loading() {
  return (
    <section className="library" aria-busy="true">
      <p id="results-count" aria-live="polite">
        正在整理片库…
      </p>
    </section>
  );
}
