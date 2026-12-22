// The first question works as a native disclosure. Each Next link also has a
// working destination on the full scenarios page if this enhancement fails.
(() => {
  'use strict';
  const deck = document.getElementById('practice');
  if (!deck) return;
  const cards = new Map([...deck.querySelectorAll('[data-topic]')].map(card => [card.dataset.topic, card]));
  const initial = 'fuel';
  let active = initial;
  function show(topic, focus) {
    const card = cards.get(topic);
    if (!card) return;
    cards.get(active).hidden = true;
    active = topic;
    card.hidden = false;
    if (focus) {
      card.querySelector('h2').focus({preventScroll:true});
      deck.scrollIntoView({block:'nearest', behavior:'instant'});
    }
  }

  function followHash() {
    const hash = location.hash;
    if (hash.startsWith('#practice-')) show(hash.slice(10), true);
    else if (!hash || hash === '#practice') show(initial, false);
  }
  for (const [topic, card] of cards) {
    const answer = card.querySelector('details');
    answer.addEventListener('toggle', () => {
      if (card.hidden || !answer.open) return;
      if (topic !== initial) answer.scrollIntoView({block:'nearest',behavior:'instant'});
      window.NickRaeMeasurement?.track('ppl_scenario_reveal', {
        event_category:'study', product:'free_ppl_cards', placement:'practice-' + topic
      });
    });
  }
  deck.addEventListener('click', event => {
    const control = event.target.closest('[data-back],[data-next],[data-restart]');
    if (!control || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const restart = control.hasAttribute('data-restart');
    const topic = restart ? initial : control.dataset.next || control.dataset.back;
    if (!cards.has(topic)) return;
    // Only known question names can enter the fragment. No answers are stored.
    if (location.hash !== '#practice-' + topic) history.pushState(null, '', '#practice-' + topic);
    event.preventDefault();
    if (restart) cards.forEach(card => { card.querySelector('details').open = false; });
    show(topic, true);
  });
  window.addEventListener('hashchange', followHash);
  followHash();
})();
