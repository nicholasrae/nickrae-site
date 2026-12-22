// The catalog cards supply the names, groups and stable fragment links.
(() => {
  const jump = document.querySelector('.catalog-jump');
  const select = jump.querySelector('select');
  for (const section of document.querySelectorAll('.catalog-section')) {
    const cards = section.querySelectorAll('.app-card[id], .book-card[id]');
    if (!cards.length) continue;
    const group = document.createElement('optgroup');
    group.label = section.querySelector('h2').textContent.trim();
    const options = Array.from(cards, card => new Option(card.querySelector('h3').textContent.trim(), card.id));
    group.append(...options.sort((a, b) => a.text.localeCompare(b.text, 'en')));
    select.append(group);
  }
  jump.querySelector('button').addEventListener('click', () => {
    if (!select.reportValidity()) return;
    const card = document.getElementById(select.value);
    if (location.hash === '#' + card.id) card.scrollIntoView({ block: 'start' });
    else location.hash = card.id;
    card.focus({ preventScroll: true });
  });
  jump.hidden = false;
})();
