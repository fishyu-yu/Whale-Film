// Native touch scrolling; mouse dragging starts only after a horizontal gesture.
let gesture = null;
let suppressClickOn = null;
const rowSelector = '.filter-options, [data-drag-scroll]';
const rows = [...document.querySelectorAll(rowSelector)];

function updateOverflow(row) {
  row.classList.toggle('is-scrollable', row.scrollWidth > row.clientWidth + 1);
}

const resizeObserver = new ResizeObserver(entries => {
  for (const entry of entries) updateOverflow(entry.target);
});
const contentObserver = new MutationObserver(entries => {
  for (const row of new Set(entries.map(entry => entry.target.closest(rowSelector)).filter(Boolean))) {
    updateOverflow(row);
  }
});
for (const row of rows) {
  row.tabIndex = 0;
  resizeObserver.observe(row);
  contentObserver.observe(row, { childList: true, subtree: true });
  updateOverflow(row);
}

document.addEventListener('pointerdown', event => {
  suppressClickOn = null;
  if (event.pointerType !== 'mouse' || event.button !== 0 || !event.isPrimary) return;
  if (event.target.closest('input, textarea, select, [contenteditable="true"]')) return;
  const row = event.target.closest(rowSelector);
  if (!row || row.scrollWidth <= row.clientWidth + 1) return;
  gesture = {
    row, pointerId: event.pointerId, x: event.clientX, y: event.clientY,
    scrollLeft: row.scrollLeft, dragging: false
  };
});

window.addEventListener('pointermove', event => {
  if (!gesture || event.pointerId !== gesture.pointerId) return;
  if (!(event.buttons & 1)) { finishGesture(); return; }
  const dx = event.clientX - gesture.x;
  const dy = event.clientY - gesture.y;
  if (!gesture.dragging) {
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 6) return;
    if (Math.abs(dy) > Math.abs(dx)) { finishGesture(); return; }
    gesture.dragging = true;
    gesture.row.classList.add('is-dragging');
    gesture.row.setPointerCapture(event.pointerId);
  }
  event.preventDefault();
  gesture.row.scrollLeft = gesture.scrollLeft - dx;
}, { passive: false });

function finishGesture() {
  if (!gesture) return;
  const current = gesture;
  gesture = null;
  current.row.classList.remove('is-dragging');
  if (current.dragging) suppressClickOn = current.row;
  if (current.row.hasPointerCapture(current.pointerId)) {
    current.row.releasePointerCapture(current.pointerId);
  }
}
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  window.addEventListener(type, event => {
    if (gesture && event.pointerId === gesture.pointerId) finishGesture();
  });
}
window.addEventListener('blur', finishGesture);
document.addEventListener('dragstart', event => {
  if (event.target.closest(rowSelector)) event.preventDefault();
});

document.addEventListener('click', event => {
  // A drag release must not choose the chip under the mouse. Keyboard clicks
  // and the next real pointer press keep their normal behavior.
  if (!suppressClickOn || event.detail === 0 || !suppressClickOn.contains(event.target)) return;
  suppressClickOn = null;
  event.preventDefault();
  event.stopImmediatePropagation();
}, true);

document.addEventListener('keydown', event => {
  const row = event.target;
  if (!row.matches?.(rowSelector) || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  if (row.scrollWidth <= row.clientWidth + 1) return;
  event.preventDefault();
  row.scrollLeft += event.key === 'ArrowRight' ? 120 : -120;
});
