// Reveal each photograph and the flight path once, independently of the other sections.
(() => {
  if (!('IntersectionObserver' in window) || matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.intersectionRatio < 0.2) continue;
      observer.unobserve(entry.target);
      entry.target.classList.remove('awaiting-entry');
    }
  }, {threshold: 0.2});

  for (const frame of document.querySelectorAll('.scene, .training-frame, .fund img, .flight-progress')) {
    frame.classList.add('awaiting-entry');
    const photo = frame.matches('img') ? frame : frame.querySelector('img');
    if (photo && !photo.complete) {
      photo.addEventListener('load', () => observer.observe(frame), {once: true});
    } else {
      observer.observe(frame);
    }
  }
})();
