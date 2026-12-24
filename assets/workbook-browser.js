// The covers are ordinary sample links first. A native dialog adds in-place reading.
(() => {
  'use strict';
  const rail = document.getElementById('books');
  const volumes = Array.from(document.querySelectorAll('.volume'));
  const reader = document.getElementById('reader');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');

  // Each shelf scrolls independently. Only the workbook shelf opens the reader.
  for (const controls of document.querySelectorAll('.rail-controls')) {
    const previous = controls.querySelector('[data-step="-1"]');
    const next = controls.querySelector('[data-step="1"]');
    const shelf = document.getElementById(next.getAttribute('aria-controls'));
    if (!shelf || shelf.children.length < 2) continue;

    function limits() {
      previous.disabled = shelf.scrollLeft < 2;
      next.disabled = shelf.scrollLeft >= shelf.scrollWidth - shelf.clientWidth - 2;
    }

    controls.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button) return;
      const stride = shelf.children[1].offsetLeft - shelf.children[0].offsetLeft;
      shelf.scrollBy({left: Number(button.dataset.step) * stride, behavior: reduced.matches ? 'instant' : 'smooth'});
    });
    // A partly visible cover can satisfy scroll snapping while its title
    // is still offscreen. Keep the entire focused item within the shelf.
    shelf.addEventListener('focusin', event => {
      const item = event.target.closest('li');
      if (!item || !event.target.matches(':focus-visible')) return;
      const bounds = shelf.getBoundingClientRect();
      const rect = item.getBoundingClientRect();
      if (rect.left < bounds.left || rect.right > bounds.right) {
        shelf.scrollBy({left: rect.left - shelf.firstElementChild.getBoundingClientRect().left - shelf.scrollLeft, behavior:'instant'});
      }
    });
    controls.hidden = false;
    shelf.addEventListener('scroll', limits, {passive: true});
    if ('ResizeObserver' in window) {
      const sizes = new ResizeObserver(limits);
      sizes.observe(shelf);
      sizes.observe(shelf.children[0]);
    } else {
      window.addEventListener('resize', limits);
    }
    limits();
  }

  if (!reader || typeof reader.showModal !== 'function') return;
  const find = selector => reader.querySelector(selector);
  const page = find('.reader-page');
  const cover = find('.reader-cover');
  const front = find('.question');
  const answer = find('.answer');
  const selector = find('select');
  const toggle = find('[data-turn]');
  const motion = find('[data-motion]');
  const sample = find('[data-placement$="-reader-sample"]');
  const book = find('[data-placement$="-reader-book"]');
  const amazon = find('[data-placement$="-reader-amazon"]');
  const narrow = matchMedia('(max-width: 800px)');
  const paperbacks = new Map(Array.from(document.querySelectorAll('.direct-products a'), a => [a.dataset.product, a]));
  const books = volumes.map(volume => {
    const detail = volume.querySelector('.book');
    const paperback = paperbacks.get(detail.dataset.product);
    return {
      link: volume.querySelector('.peek'), excerpt: volume.querySelector('template'),
      label: detail.textContent, title: detail.getAttribute('aria-label'),
      details: detail.getAttribute('href'), paperback
    };
  });
  if (!rail) {
    const link = document.querySelector('.look-inside');
    const excerpt = document.getElementById('workbook-excerpt');
    if (!link || !excerpt) return;
    books.push({
      link, excerpt, label: excerpt.dataset.label, title: link.getAttribute('aria-label').replace(/^Look inside /, ''),
      details: '#inside', paperback: document.querySelector('.format-actions .primary')
    });
    find('.page-controls').hidden = true;
  }
  if (!books.length || books.some(b => !b.link || !b.excerpt || !b.paperback)) return;

  const wings = document.querySelector('.site-header .wings');
  if (wings) {
    for (const line of reader.querySelectorAll('.running')) line.append(wings.cloneNode(true));
  }
  // The back of the turning leaf is a visual copy. Only the original text
  // participates in the accessibility tree, including on a single-page screen.
  const reverse = front.cloneNode(true);
  reverse.className = 'leaf reverse';
  reverse.setAttribute('aria-hidden', 'true');
  reverse.querySelector('.fold').remove();
  page.append(reverse);

  let current = 0, shown = 0, fraction = 0, animation = 0;
  let opener, grab, jumping;
  let plain = false;
  const clamp = value => Math.max(0, Math.min(value, 1));
  const moving = () => !reduced.matches && !plain;
  function rest() {
    cancelAnimationFrame(animation);
    animation = 0;
    fraction = shown;
    grab = null;
    page.classList.remove('turn', 'drag');
    for (const el of [front, reverse, answer]) el.removeAttribute('style');
    page.classList.toggle('answered', !!shown);
    front.setAttribute('aria-hidden', String(!!shown && narrow.matches));
    answer.setAttribute('aria-hidden', String(!shown));
    toggle.setAttribute('aria-expanded', String(!!shown));
    toggle.querySelector('span').textContent = shown ? 'Back to question' : 'Turn for answer';
    motion.hidden = reduced.matches;
    motion.textContent = plain ? 'Enable motion' : 'Disable motion';
    if (reader.open) {
      const passage = shown ? answer : front;
      find('[role=status]').textContent = books[current].label + '. ' + passage.querySelector('.passage').innerText;
    }
  }

  function select(index) {
    current = (index + books.length) % books.length;
    const {link, excerpt, label, title, details, paperback} = books[current];
    selector.selectedIndex = current;
    find('#reader-name').textContent = title;
    find('.position').textContent = rail ? 'Book ' + (current + 1) + ' of ' + books.length : label;
    const image = link.querySelector('img').cloneNode(true);
    image.removeAttribute('class');
    image.draggable = false;
    image.sizes = '460px';
    cover.replaceChildren(image);
    const text = excerpt.content.cloneNode(true);
    const question = text.querySelector('blockquote');
    const prompt = text.querySelector('.radio-prompt');
    page.classList.toggle('short', !prompt && question.textContent.length < 122);
    const passage = front.querySelector('.passage');
    passage.replaceChildren(text.querySelector('.source'), question);
    if (prompt) passage.append(prompt);
    reverse.querySelector('.passage').replaceChildren(...Array.from(passage.children, el => el.cloneNode(true)));
    for (const line of page.querySelectorAll('.running span')) line.textContent = label;
    find('.explanation').replaceChildren(text.querySelector('.sample-answer p'));
    find('.facts').replaceChildren(text.querySelector('.print-facts'), text.querySelector('.book-scope'));

    // Reuse the existing sample, product and edition links, including attribution.
    sample.setAttribute('href', link.getAttribute('href'));
    book.setAttribute('href', details);
    amazon.setAttribute('href', paperback.getAttribute('href'));
    amazon.setAttribute('aria-label', 'Paperback on Amazon for ' + title + ' (opens a new tab)');
    amazon.hidden = false;
    for (const a of [sample, book, amazon]) a.dataset.product = link.dataset.product;
    reader.scrollTop = 0;
    shown = 0;
    rest();
  }

  // Reflect the lifted corner across the fold between its original and
  // dragged positions. Clip both sides against that same line, so there
  // is no seam or backwards text as the question lands on the left.
  function paint(value) {
    fraction = clamp(value);
    const p = Math.min(.999995, Math.max(.000005, value));
    const {width: w, height: h} = front.getBoundingClientRect();
    const dx = 2*w*p, dy = 1.06*w*p*(1-p);
    const length = Math.hypot(dx, dy);
    const a = dx / length, b = dy / length, k = a*w + b*h - length/2;
    function cut(sign) {
      const corners = [[0,0], [w,0], [w,h], [0,h]], points = [];
      const distance = ([x,y]) => sign * (a*x + b*y - k);
      for (let i = 0; i < 4; i++) {
        const u = corners[i], v = corners[(i+1)%4], m = distance(u), n = distance(v);
        if (m >= 0) points.push(u);
        if ((m >= 0) !== (n >= 0)) {
          const t = m / (m - n);
          points.push([u[0] + t*(v[0]-u[0]), u[1] + t*(v[1]-u[1])]);
        }
      }
      return 'polygon(' + points.map(([x,y]) => (sign < 0 ? x : w-x) + 'px ' + y + 'px').join(',') + ')';
    }
    front.style.clipPath = cut(-1);
    reverse.style.clipPath = cut(1);
    const A = 1-2*a*a, B = -2*a*b;
    reverse.style.transform = 'matrix(' + [-A,-B,B,-A,A*w+2*k*a,B*w+2*k*b].join(',') + ')';
    const lift = Math.sin(Math.PI*fraction);
    reverse.style.filter = 'brightness('+(1+.04*lift)+')';
    const angle = Math.atan2(b,a)*180/Math.PI, offset = a*w + b*h - k;
    const shade = (degrees, stops) => 'linear-gradient(' + degrees + 'deg,' + stops + ')';
    front.style.setProperty('--light', shade(90+angle, 'transparent '+(k-(48+56*lift))+'px,#61451d33 '+(k-7)+'px,#30200f55 '+k+'px'));
    answer.style.setProperty('--light', shade(90+angle, 'transparent '+(k-1)+'px,#39230778 '+k+'px,transparent '+(k+32+54*lift)+'px'));
    reverse.style.setProperty('--light', shade(90-angle, 'transparent '+(offset-100)+'px,#926f4020 '+(offset-50)+'px,#ffffffc4 '+(offset-16)+'px,#68451c44 '+offset+'px'));
  }

  function turn(end) {
    const from = fraction;
    if (!moving() || Math.abs(end-from) < .005) {
      shown = end;
      rest();
      return;
    }
    page.classList.add('turn');
    const start = performance.now(), duration = 180 + Math.abs(end-from)*465;
    function frame(now) {
      const t = clamp((now-start)/duration);
      if (t >= 1) {
        shown = end;
        rest();
        return;
      }
      paint(from + (end-from)*t*t*(3-2*t));
      animation = requestAnimationFrame(frame);
    }
    frame(start);
  }

  books.forEach(({link, label}, index) => {
    selector.add(new Option(label, index));
    link.setAttribute('aria-haspopup', 'dialog');
    link.addEventListener('click', event => {
      if (event.defaultPrevented || event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      jumping = false;
      opener = link;
      select(index);
      const start=link.querySelector('img').getBoundingClientRect();
      reader.showModal();
      if (moving() && reader.animate && start.width) {
        const end=reader.getBoundingClientRect();
        const dx=start.left+start.width/2-end.left-end.width/2;
        const dy=start.top+start.height/2-end.top-end.height/2;
        const scale=Math.max(.32,Math.min(.87,start.width/end.width));
        reader.animate([{transform:'translate('+dx+'px,'+dy+'px) scale('+scale+')',opacity:.25},
                        {transform:'none',opacity:1}],{duration:350,easing:'cubic-bezier(.2,.78,.25,1)'});
      }
      event.preventDefault();
      // Do not count opening the excerpt as a visit to the full sample.
      link.dataset.event = 'workbook_excerpt_open';
    });
  });
  selector.addEventListener('change', () => select(selector.selectedIndex));
  toggle.addEventListener('click', () => { if (!animation && !grab) turn(1-shown); });
  motion.addEventListener('click', () => { plain = !plain; rest(); });
  reader.addEventListener('click', event => {
    const button = event.target.closest('button[data-step]');
    if (button) select(current + Number(button.dataset.step));
    const target = event.target.closest('a');
    jumping = !rail && (target === sample || target === book) && !event.metaKey && !event.ctrlKey;
    if (event.target === reader || event.target.closest('.close') || jumping) reader.close();
  });
  reader.addEventListener('keydown', event => {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    // Safari may skip links and buttons entirely with limited keyboard access.
    if (event.key === 'Tab') {
      const stops = Array.from(reader.querySelectorAll('button, select, a[href]')).filter(el => el.getClientRects().length);
      const direction = event.shiftKey ? -1 : 1;
      const index = stops.indexOf(document.activeElement);
      event.preventDefault();
      stops[(index + direction + stops.length) % stops.length].focus();
    } else if (!event.shiftKey && event.target !== selector && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault();
      const right = event.key === 'ArrowRight';
      if (rail) select(current + (right ? 1 : -1));
      else if (!animation && !grab) turn(Number(right));
    }
  });
  reader.addEventListener('close', () => {
    if (reader.open) return;
    rest();
    find('[role=status]').textContent = '';
    delete opener.dataset.event;
    // Keep native same-page navigation and its scroll position.
    if (!jumping) opener.focus({preventScroll: true});
  });

  // Keep vertical scrolling, pinch zoom and browser edge gestures native.
  page.addEventListener('pointerdown', event => {
    if (!event.isPrimary) { rest(); return; }
    if (event.button || animation || event.clientX < 25 || event.clientX > innerWidth-25) return;
    const box = page.getBoundingClientRect(), width = box.width / (narrow.matches ? 1 : 2);
    if (!narrow.matches && !shown && event.clientX < box.left+width) return;
    grab = {id: event.pointerId, x: event.clientX, y: event.clientY, width, drag: false};
    page.setPointerCapture(event.pointerId);
  });
  page.addEventListener('pointermove', event => {
    if (!grab || grab.id !== event.pointerId) return;
    const dx = grab.x-event.clientX, dy = grab.y-event.clientY;
    if (!grab.drag) {
      if (Math.abs(dy) > Math.max(7, Math.abs(dx))) { grab = null; return; }
      if (Math.abs(dx) < 7 || (shown ? dx > 0 : dx < 0)) return;
      grab.drag = true;
      page.classList.add('drag');
      if (moving()) page.classList.add('turn');
    }
    if (moving()) paint(shown + dx/(grab.width*(narrow.matches ? 1.08 : 1.7)));
  });
  function release(event) {
    if (!grab || grab.id !== event.pointerId) return;
    const {x, y, width, drag} = grab;
    grab = null;
    if (event.type !== 'pointerup') { rest(); return; }
    const dx = x-event.clientX;
    const tap = !drag && Math.abs(dx) < 7 && Math.abs(y-event.clientY) < 7;
    const complete = drag && (shown ? -dx : dx) > Math.min(66, width*.16);
    turn(tap || complete ? 1-shown : shown);
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) page.addEventListener(type, release);
  for (const media of [narrow, reduced]) media.addEventListener('change', rest);
})();
