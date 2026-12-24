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

// A visitor can browse the original photographs without leaving the story.
(() => {
 const frame=document.querySelector('.training-frame');
 const photos=['.training-frame img','.scene','.fund img'].map(s=>document.querySelector(s));
 if(!frame || photos.some(p=>!p) || !window.HTMLDialogElement) return;
 const launch=document.createElement('button');
 launch.type='button';
 launch.className='open-photos';
 launch.textContent='View 3 photos';
 frame.append(launch);
 const viewer=document.createElement('dialog');
 viewer.className='flight-photos';
 viewer.setAttribute('aria-label','Flying photos');
 viewer.innerHTML='<div class="photo-stage"></div><div class="photo-actions"><button type="button" aria-label="Previous photo">←</button><span role="status"></span><button type="button" aria-label="Next photo">→</button><button type="button" autofocus>Close</button></div>';
 document.body.append(viewer);
 const [prev,next,close]=viewer.querySelectorAll('button');
 const stage=viewer.firstElementChild;
 const captions=['Pensacola','In the cockpit','Over the water'];
 let index=0,revision=0;
 function show(step){
  index=(index+step+photos.length)%photos.length;
  const n=index,id=++revision;
  const img=new Image();
  img.alt=photos[n].alt;
  if(n===1)img.style.transform='scaleX(-1)';
  img.onload=()=>{
   if(revision!==id)return;
   const old=stage.lastElementChild;
   stage.replaceChildren(...(old?[old]:[]),img);
   if(old)old.alt='';
   viewer.querySelector('[role=status]').textContent=(n+1)+' / 3 · '+captions[n];
   if(old&&img.animate&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
    const fx=img.animate([{opacity:0,scale:1.035},{opacity:1,scale:1}],{duration:360,easing:'ease-out'});
    fx.onfinish=()=>old.remove();
   }else old?.remove();
  };
  img.onerror=()=>{if(revision===id)viewer.querySelector('[role=status]').textContent='Photo unavailable'};
  img.src=photos[n].src;
 }
 launch.onclick=()=>{index=0;viewer.showModal();show(0)};
 prev.onclick=()=>show(-1);
 next.onclick=()=>show(1);
 close.onclick=()=>viewer.close();
 viewer.onclose=()=>{revision++;stage.replaceChildren();launch.focus({preventScroll:true})};
 viewer.onkeydown=e=>{if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();show(e.key==='ArrowRight'?1:-1)}};
})();
