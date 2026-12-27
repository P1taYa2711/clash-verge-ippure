export const hideInitialOverlay = () => {
  const overlay = document.getElementById('initial-loading-overlay')
  if (!overlay || overlay.dataset.hidden) return

  overlay.dataset.hidden = 'true'
  // The overlay belongs to the document, including across StrictMode remounts.
  window.setTimeout(() => overlay.remove(), 240)
}
