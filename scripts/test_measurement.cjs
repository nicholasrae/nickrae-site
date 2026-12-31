// Dependency-free behavioral tests of the actual site.js functions.
// No network requests or real subscribers. Run from the repository root: node scripts/test_measurement.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const site = path.resolve(__dirname, '../assets/site.js');
const source = fs.readFileSync(site, 'utf8');
const tests = [];
// Substituted only inside the VM. Never written into website source.
const TEST_GA4_ID = 'G-TEST000001';

class Events {
  constructor() { this.listeners = {}; }
  addEventListener(name, fn, options = false) {
    const capture = options === true || !!options?.capture;
    (this.listeners[name] ||= []).push({fn, capture});
  }
  removeEventListener(name, fn, options = false) {
    const capture = options === true || !!options?.capture;
    this.listeners[name] = (this.listeners[name] || []).filter(listener => listener.fn !== fn || listener.capture !== capture);
  }
  dispatchAtTarget(event) {
    event.eventPhase = 2;
    for (const capture of [true, false]) {
      for (const listener of this.listeners[event.type] || []) if (listener.capture === capture) listener.fn(event);
    }
  }
  dispatchEvent(event) {
    if (!event.target || event.target === this) return this.dispatchAtTarget(event);
    // This object is the ancestor used by these DOM doubles. Capture runs
    // before the target, then non-capture listeners run during bubbling.
    event.eventPhase = 1;
    for (const listener of this.listeners[event.type] || []) if (listener.capture) listener.fn(event);
    event.target.dispatchAtTarget?.(event);
    event.eventPhase = 3;
    for (const listener of this.listeners[event.type] || []) if (!listener.capture) listener.fn(event);
    event.eventPhase = 0;
  }
}
class Element extends Events {
  constructor() {
    super(); this.isConnected = true; this.hidden = false;
    this.style = {display: 'block', visibility: 'visible', opacity: '1'};
    this.rect = {left: 0, top: 100, right: 500, bottom: 400, width: 500, height: 300};
  }
  getClientRects() { return this.hidden ? [] : [this.rect]; }
  getBoundingClientRect() { return this.rect; }
}
function environment({session = new Map(), allowed = false, initialConsent = allowed ? 'allow' : null, origin = 'https://nickrae.net', ga4Id = TEST_GA4_ID, autoLoad = true, baseTarget = null, search = '?email=secret@example.com', gpc = false} = {}) {
  const storage = new Map(initialConsent ? [['nickrae_analytics_consent_v1', initialConsent]] : []);
  const scripts = [], createdScripts = [], observers = [], intersections = [], cookieWrites = [], reloads = [];
  const timers = new Map(), navigations = [];
  let timerId = 0, clock = 0;
  const document = new Events();
  Object.assign(document, {
    readyState: 'loading', referrer: 'https://example.com/article?email=secret@example.com#token',
    body: {dataset: {}, classList: {contains() {return false;}}},
    documentElement: {style: {removeProperty() {}}},
    getElementById() { return null; },
    createElement(tag) {
      const el = {tag, isConnected: false, remove() { this.isConnected = false; const i = scripts.indexOf(el); if (i >= 0) scripts.splice(i, 1); }};
      if (tag === 'script') createdScripts.push(el);
      return el;
    },
    head: {appendChild(el) { el.isConnected = true; scripts.push(el); if (autoLoad && !el.loaded) { el.loaded = true; el.onload?.(); } }},
    querySelectorAll(selector) { return selector.includes('googletagmanager') ? scripts : []; },
    querySelector(selector) {
      if (selector === 'base[target]' && baseTarget !== null) return {getAttribute: () => baseTarget};
      return this.querySelectorAll(selector)[0] || null;
    }
  });
  Object.defineProperty(document, 'cookie', {
    get() { return '_ga=test; _ga_EXAMPLE=test'; }, set(v) { cookieWrites.push(v); }
  });
  const window = new Events(), diagnostics = [];
  window.addEventListener('nickrae:test-event', e => diagnostics.push(e.detail));
  Object.assign(window, {
    location: new URL(origin + '/aviation-workbooks/private-pilot/' + search + '#private-token'),
    navigator: {globalPrivacyControl: gpc},
    innerWidth: 1000, innerHeight: 800,
    sessionStorage: {getItem: k => session.get(k) ?? null, setItem: (k,v) => session.set(k,v), removeItem: k => session.delete(k)},
    localStorage: {getItem: k => storage.get(k) || null, setItem: (k,v) => storage.set(k,v), removeItem: k => storage.delete(k)},
    getComputedStyle: e => e.style,
    setTimeout(fn, delay) {const id=++timerId;timers.set(id,{fn,at:clock+delay});return id;},
    clearTimeout(id) {timers.delete(id);}
  });
  window.location.assign = url => navigations.push(url);
  window.location.reload=()=>reloads.push({
    consent: window.NickRaePrivacy.consent(),
    savedConsent: storage.get('nickrae_analytics_consent_v1') || null,
    disabled: window[`ga-disable-${ga4Id}`],
    scriptCount: scripts.length,
    clearedCookies: cookieWrites.length,
    lastConsent: Array.from(window.dataLayer || []).filter(x=>x[0]==='consent').at(-1)?.[2]
  });
  class Observer {
    constructor(fn) { this.fn = fn; observers.push(this); }
    observe(target) { this.target = target; }
    disconnect() {}
  }
  class Intersection {
    constructor(fn) { this.fn = fn; intersections.push(this); }
    observe() {} unobserve() {}
  }
  const context = {window, document, URL, URLSearchParams, Set, Date, MutationObserver: Observer,
    IntersectionObserver: Intersection, CustomEvent: class {constructor(type, init) {this.type = type; this.detail = init?.detail;}}, console};
  const idPattern = /const GA4_ID = (?:null|'G-[A-Z0-9]+'|\"G-[A-Z0-9]+\");/;
  assert(idPattern.test(source), 'Expected exactly one explicit GA4 configuration constant');
  const fixtureSource = source.replace(idPattern, `const GA4_ID = ${JSON.stringify(ga4Id)};`);
  const marker = fixtureSource.lastIndexOf('})();');
  assert(marker > 0);
  const instrumented = fixtureSource.slice(0, marker) +
    'window.testAPI = {signupError, attachGlobalTracking, measurePplSignup, preservePplAttribution, attachPplNativeAttribution, attachPplAmazonAttribution, refreshPplAmazonLinks};\n' + fixtureSource.slice(marker);
  vm.runInNewContext(instrumented, context, {filename: site});
  const allEvents = () => Array.from(window.dataLayer || []).filter(x => x[0] === 'event').map(x => ({name: x[1], params: x[2]}));
  const events = () => allEvents().filter(x => x.name !== 'page_view');
  const commands = name => Array.from(window.dataLayer || []).filter(x => x[0] === name);
  const finishLoading = () => { const script = createdScripts.at(-1); script.loaded = true; script.onload?.(); };
  const click = (href, dataset = {}, text = 'Do not collect this text', options = {}) => {
    const attributes=options.attributes || {};
    const link = {
      href, dataset, textContent: text, onclick:options.onclick || null,
      closest() {return this;}, matches:selector => selector==='a[href]' && options.tag!=='button',
      getAttribute:key => attributes[key] ?? null, hasAttribute:key => Object.hasOwn(attributes,key)
    };
    const event={type:'click',target:link,button:0,cancelable:true,defaultPrevented:false,preventCalls:0,
      preventDefault() {this.preventCalls+=1;if(this.cancelable)this.defaultPrevented=true;},...options.event};
    document.dispatchEvent(event);
    return event;
  };
  const advanceTimers = ms => {
    clock+=ms;
    for(const [id,timer] of timers) if(timer.at<=clock) {timers.delete(id);timer.fn();}
  };
  return {window, document, storage, session, diagnostics, scripts, createdScripts, observers, intersections, cookieWrites, reloads, events, allEvents, commands, click, finishLoading, timers, navigations, advanceTimers};
}
function signupFixture(afterSubscribe) {
  const signup = new Element(), form = new Element();
  const statuses = [];
  form.matches = selector => selector === 'form[data-uid="899d974875"]';
  form.getAttribute = name => name === 'data-options'
    ? JSON.stringify({settings: {after_subscribe: afterSubscribe}})
    : null;
  // Any attempt to read the entered email fails this test immediately.
  Object.defineProperty(form, 'value', {get() {throw Error('PII read');}});
  signup.querySelector = selector => selector.startsWith('form') ? form : statuses[0] || null;
  signup.querySelectorAll = () => statuses;
  const submit = () => signup.dispatchEvent({type: 'submit', target: form});
  const complete = () => {
    const event = {type: 'ckjs:submission:complete', target: form};
    Object.defineProperty(event, 'detail', {get() {throw Error('Kit event PII read');}});
    signup.dispatchEvent(event);
  };
  const addSuccess = (hidden = false) => {const node = new Element();node.hidden = hidden;statuses.push(node);return node;};
  return {signup, form, statuses, submit, complete, addSuccess};
}
function test(name, fn) { fn(); tests.push(name); }
function assertSharedTag(e) {
  const configs = e.commands('config');
  assert.deepEqual(configs.map(c => c[1]), ['AW-18126210838']);
  assert.equal(configs[0][2].send_page_view, false);
}


test('Plain signup failure messages preserve useful Kit validation', () => {
  const {signupError} = environment().window.testAPI;
  for (const text of ['TypeError: Failed to fetch','TypeError: Load failed','NetworkError when attempting to fetch resource.']) {
    assert.match(signupError(text), /Check your connection and try again/);
  }
  assert.match(signupError('Unprocessable Entity'), /Check your email address and try again/);
  assert.equal(signupError('Already subscribed.'),'Already subscribed.');
  assert.equal(signupError(''),'');
});

test('Fresh no-consent state loads no Google script and queues no clicks', () => {
  const e = environment(); e.window.testAPI.attachGlobalTracking();
  e.click('https://www.amazon.com/dp/B0GN81JP9R');
  assert.equal(e.scripts.length, 0); assert.equal(e.events().length, 0);
});
test('OpenClaw checkout links keep owned placement but omit all visitor-supplied URL values', () => {
  const raw = fs.readFileSync(path.resolve(__dirname, '../openclaw-playbook/index.html'), 'utf8');
  const placements = ['nav', 'hero-primary', 'preview-section', 'final-cta'];
  const destinations = placements.map(placement =>
    'https://nicholasrae.gumroad.com/l/openclaw-playbook?wanted=true&utm_source=nickrae&utm_medium=landing-page&utm_campaign=openclaw-playbook&utm_content='
    + placement + '&cta_placement=' + placement);
  for (const options of [{initialConsent:'deny'}, {allowed:true}, {allowed:true,gpc:true}]) {
    const e = environment({...options, search:'?gclid=private&gbraid=private&wbraid=private&msclkid=private&utm_term=private&utm_source=private&utm_medium=private&utm_campaign=private&utm_content=private'});
    e.window.location.pathname = '/openclaw-playbook/';
    const links = [...raw.matchAll(/<a\b[^>]*\bdata-track="checkout"[^>]*>/g)].map(([tag]) => ({
      href: tag.match(/\bhref="([^"]+)"/)[1].replaceAll('&amp;', '&'),
      dataset: {placement: tag.match(/\bdata-placement="([^"]+)"/)[1], track: 'checkout'},
      getAttribute(name) {return name === 'href' ? this.href : null;},
      hasAttribute() {return false;}
    }));
    const query = e.document.querySelectorAll;
    e.document.querySelectorAll = selector => ['a[href]', 'a[data-track="checkout"]'].includes(selector) ? links : query(selector);
    for (const [, body] of raw.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      if (body.includes('document.documentElement.classList.add')) continue;
      vm.runInNewContext(body, {window:e.window, document:e.document, URL, URLSearchParams});
    }
    e.document.dispatchEvent({type:'DOMContentLoaded'});
    assert.deepEqual(links.map(link => link.href), destinations);
    for (const link of links) e.click(link.href, link.dataset, '', {attributes:{target:'_blank'}});
    assert.equal(e.events().length, options.allowed && !options.gpc ? 4 : 0);
    for (const {name, params} of e.events()) {
      assert.equal(name, 'openclaw_checkout_click');
      assert.equal(params.link_url, 'https://nicholasrae.gumroad.com/l/openclaw-playbook');
      assert(placements.includes(params.placement));
    }
    assert(!JSON.stringify(e.allEvents()).includes('private-token'));
  }
});
const pplCampaignQuery = 'utm_source=youtube&utm_medium=video&utm_campaign=free_ppl_cards&utm_content=laxHqAqtRIg';
const xArticleCampaignQuery = 'utm_source=x&utm_medium=social&utm_campaign=free_ppl_cards&utm_content=flight_funded_article';
const googleSearchCampaignQuery = 'utm_source=google&utm_medium=cpc&utm_campaign=free_ppl_cards&utm_content=ppl_search_v1';
const medguideNewsletterPath = '/blog/faa-medguide-pilot-medication-guide.html';
const medguideNewsletterQuery = 'utm_source=pilot_ai_tools&utm_medium=email&utm_campaign=faa_medguide_20261022&utm_content=companion_article';
function attributionLinks(e, hrefs) {
  const links = hrefs.map((href) => {
    let attribute = href;
    return {
      get href() {return new URL(attribute, e.window.location.href).toString();},
      set href(value) {attribute = value;},
      getAttribute: name => name === 'href' ? attribute : null,
      hasAttribute: () => false
    };
  });
  const originalQuery = e.document.querySelectorAll;
  e.document.querySelectorAll = selector => selector === 'a[href]' ? links : originalQuery(selector);
  return links;
}
const amazonAttributionDestinations = {
  ppl_workbook: 'https://www.amazon.com/dp/B0GN81JP9R?maas=maas_adg_DBA815843312363D5D3F45083F4C4E79_afap_abs&ref_=aa_maas&tag=maas',
  ppl_workbook_kindle: 'https://www.amazon.com/dp/B0GN3LCV4F?maas=maas_adg_19FC51D8CF41E7D8A86DAE468A4AF5C2_afap_abs&ref_=aa_maas&tag=maas'
};
function amazonLinkFixture(e, specs = [
  {product:'ppl_workbook',placement:'private-pilot-hero'},
  {product:'ppl_workbook_kindle',placement:'private-pilot-hero'},
  {product:'ppl_workbook',placement:'private-pilot-formats'},
  {product:'ppl_workbook_kindle',placement:'private-pilot-formats'}
]) {
  const links=specs.map(spec=>Object.assign(new Element(),{
    href:spec.href || amazonAttributionDestinations[spec.product]?.split('?')[0] || 'https://www.amazon.com/dp/B0OTHERBOOK',
    dataset:{product:spec.product,placement:spec.placement},attributes:{...spec.attributes},
    matches:selector=>selector==='a[href]',closest() {return this;},
    getAttribute(name) {return name==='href'?this.href:this.attributes[name]??null;},
    hasAttribute(name) {return Object.hasOwn(this.attributes,name);}
  }));
  const query=e.document.querySelectorAll;
  e.document.querySelectorAll=selector=>selector==='a[href]'?links:query(selector);
  const gesture=(index,type,overrides={})=>{
    const event={type,target:links[index],button:0,cancelable:true,defaultPrevented:false,preventCalls:0,
      preventDefault() {this.preventCalls++;if(this.cancelable)this.defaultPrevented=true;},...overrides};
    e.document.dispatchEvent(event);return event;
  };
  return {links,gesture,raw:links.map(link=>link.href)};
}
test('Verified Amazon destinations cover exactly four owned PPL buttons without requiring SDK receipt', () => {
  for(const suffix of ['', 'index.html']) {
    const e=environment({initialConsent:'allow',search:'?'+googleSearchCampaignQuery});
    e.window.location.pathname+=suffix;const f=amazonLinkFixture(e);e.window.testAPI.attachPplAmazonAttribution();
    assert.deepEqual(f.links.map(link=>link.href),f.links.map(link=>amazonAttributionDestinations[link.dataset.product]));
    assert.equal(e.scripts.length,0);assert.equal(e.allEvents().length,0);assert.equal(e.navigations.length,0);
  }
});
test('Amazon attribution stays raw outside exact consented production PPL campaign and for every QA parameter', () => {
  const contexts=[
    {},{initialConsent:'deny'},{initialConsent:'allow',gpc:true},
    ...['1','0','','1&analytics_test=1'].map(value=>({initialConsent:'allow',search:'?'+googleSearchCampaignQuery+'&analytics_test='+value})),
    ...['http://nickrae.net','http://localhost:8080','https://nickrae-preview.pages.dev','https://pilotaitools.com'].map(origin=>({initialConsent:'allow',origin})),
    ...['','utm_source=google',googleSearchCampaignQuery.replace('cpc','social'),googleSearchCampaignQuery+'&utm_content=ppl_search_v1'].map(search=>({initialConsent:'allow',search:'?'+search}))
  ];
  for(const context of contexts) {
    const e=environment({search:'?'+googleSearchCampaignQuery,...context});const f=amazonLinkFixture(e);
    e.window.testAPI.attachPplAmazonAttribution();assert.deepEqual(f.links.map(link=>link.href),f.raw,JSON.stringify(context));
  }
  const e=environment({initialConsent:'allow',search:'?'+googleSearchCampaignQuery});e.window.location.pathname='/blog/checkride-prep-guide.html';
  const f=amazonLinkFixture(e);e.window.testAPI.attachPplAmazonAttribution();assert.deepEqual(f.links.map(link=>link.href),f.raw);
});
test('Owned Amazon links refresh on grant, denial, reset and failed withdrawal storage without touching other destinations', () => {
  for(const action of ['deny','reset']) {
    const e=environment({search:'?'+googleSearchCampaignQuery});const f=amazonLinkFixture(e);e.window.testAPI.attachPplAmazonAttribution();
    assert.deepEqual(f.links.map(link=>link.href),f.raw);e.window.NickRaePrivacy.allow();
    assert(f.links.every(link=>link.href.includes('maas_adg_')));
    e.window.localStorage.setItem=()=>{throw Error('Storage blocked');};
    e.window.localStorage.removeItem=()=>{throw Error('Storage blocked');};
    e.window.NickRaePrivacy[action]();assert.deepEqual(f.links.map(link=>link.href),f.raw);
  }
  const e=environment({initialConsent:'allow',search:'?'+googleSearchCampaignQuery});
  const f=amazonLinkFixture(e,[
    {product:'ppl_workbook',placement:'private-pilot-hero',href:'https://www.amazon.com/dp/B0GN81JP9R?tag=deliberate'},
    {product:'ppl_workbook',placement:'another-placement'},
    {product:'instrument_workbook',placement:'private-pilot-hero',href:'https://www.amazon.com/dp/B0OTHERBOOK'},
    {product:'ppl_workbook',placement:'private-pilot-hero',href:'https://www.amazon.com.evil.example/dp/B0GN81JP9R'}
  ]);
  e.window.testAPI.attachPplAmazonAttribution();e.window.NickRaePrivacy.allow();assert.deepEqual(f.links.map(link=>link.href),f.raw);
});
test('Amazon links follow cross-tab choice and current GPC on focus or resumed pages', () => {
  const e=environment({search:'?'+googleSearchCampaignQuery});const f=amazonLinkFixture(e);e.window.testAPI.attachPplAmazonAttribution();
  e.window.localStorage.setItem('nickrae_analytics_consent_v1','allow');e.window.dispatchEvent({type:'storage',key:'nickrae_analytics_consent_v1'});
  assert(f.links.every(link=>link.href.includes('maas_adg_')));
  e.window.navigator.globalPrivacyControl=true;e.window.dispatchEvent({type:'focus'});assert.deepEqual(f.links.map(link=>link.href),f.raw);
  e.window.navigator.globalPrivacyControl=false;e.window.dispatchEvent({type:'pageshow'});assert(f.links.every(link=>link.href.includes('maas_adg_')));
  e.window.localStorage.setItem('nickrae_analytics_consent_v1','deny');e.window.dispatchEvent({type:'storage',key:'nickrae_analytics_consent_v1'});
  assert.deepEqual(f.links.map(link=>link.href),f.raw);
});
test('Native and menu gestures recheck GPC without preventing or synthesizing navigation', () => {
  for(const type of ['pointerdown','keydown','click','auxclick','contextmenu','focusin']) {
    const e=environment({initialConsent:'allow',search:'?'+googleSearchCampaignQuery});const f=amazonLinkFixture(e);e.window.testAPI.attachPplAmazonAttribution();
    assert(f.links[0].href.includes('maas_adg_'));e.window.navigator.globalPrivacyControl=true;
    const event=f.gesture(0,type);assert.equal(f.links[0].href,f.raw[0],type);assert.equal(event.preventCalls,0);
    assert.equal(e.navigations.length,0);assert.equal(e.allEvents().length,0);
  }
});
test('Delayed Amazon navigation rechecks withdrawal, storage, GPC and QA at actual assignment', () => {
  for(const change of ['deny','reset','storage','gpc','qa']) {
    const e=environment({search:'?'+googleSearchCampaignQuery});const f=amazonLinkFixture(e);
    e.window.testAPI.attachPplAmazonAttribution();e.window.testAPI.attachGlobalTracking();e.window.NickRaePrivacy.allow();
    const click=f.gesture(0,'click');assert.equal(click.preventCalls,1);assert.equal(e.navigations.length,0);
    const callback=e.events()[0].params.event_callback;
    if(change==='gpc')e.window.navigator.globalPrivacyControl=true;
    else if(change==='qa')e.window.location.search+='&analytics_test=1';
    else if(change==='storage') {e.window.localStorage.setItem('nickrae_analytics_consent_v1','deny');e.window.dispatchEvent({type:'storage',key:'nickrae_analytics_consent_v1'});}
    else e.window.NickRaePrivacy[change]();
    e.advanceTimers(250);callback();assert.deepEqual(e.navigations,[f.raw[0]],change);assert.equal(f.links[0].href,f.raw[0]);
  }
});
test('Eligible Amazon navigation uses exact export once while GA4 remains an outbound diagnostic', () => {
  const e=environment({search:'?'+googleSearchCampaignQuery+'&email=secret%40example.com&gclid=synthetic-not-a-click'});const f=amazonLinkFixture(e);
  e.window.testAPI.attachPplAmazonAttribution();e.window.testAPI.attachGlobalTracking();e.window.NickRaePrivacy.allow();
  f.gesture(1,'click');const event=e.events()[0];assert.equal(event.name,'amazon_click');
  assert.equal(event.params.link_url,f.raw[1]);assert.equal(event.params.send_to,TEST_GA4_ID);
  event.params.event_callback();e.advanceTimers(250);assert.deepEqual(e.navigations,[amazonAttributionDestinations.ppl_workbook_kindle]);
  const payload=JSON.stringify(e.allEvents());for(const value of ['maas_adg_','secret','synthetic-not-a-click'])assert(!payload.includes(value));
  assert.deepEqual(e.allEvents().map(event=>event.name),['page_view','amazon_click']);
});
test('Amazon routing preserves modified and new-tab gestures, future explicit URLs and changed metadata', () => {
  for(const overrides of [{metaKey:true},{ctrlKey:true},{shiftKey:true},{altKey:true},{button:1}]) {
    const e=environment({search:'?'+googleSearchCampaignQuery});const f=amazonLinkFixture(e);e.window.testAPI.attachPplAmazonAttribution();e.window.testAPI.attachGlobalTracking();e.window.NickRaePrivacy.allow();
    const event=f.gesture(0,'click',overrides);assert.equal(event.preventCalls,0);assert.equal(e.navigations.length,0);assert.equal(f.links[0].href,amazonAttributionDestinations.ppl_workbook);
  }
  const e=environment({search:'?'+googleSearchCampaignQuery});const f=amazonLinkFixture(e);e.window.testAPI.attachPplAmazonAttribution();e.window.testAPI.attachGlobalTracking();e.window.NickRaePrivacy.allow();
  f.links[0].attributes.target='_blank';assert.equal(f.gesture(0,'click').preventCalls,0);assert.equal(e.navigations.length,0);
  const deliberate='https://www.amazon.com/dp/B0GN81JP9R?tag=another-feature';f.links[1].href=deliberate;
  delete f.links[2].dataset.product;e.window.NickRaePrivacy.deny();
  assert.equal(f.links[1].href,deliberate);assert.equal(f.links[2].href,f.raw[2]);
});
test('Published YouTube campaign survives navigation and Kit fallback without copying private query values', () => {
  const e = environment();
  e.window.location.search = '?' + pplCampaignQuery + '&email=secret%40example.com&token=private-token&utm_term=private-keyword';
  const links = attributionLinks(e, [
    '/blog/?sort=recent#articles',
    '/aviation-workbooks/private-pilot/#free-ppl-cards',
    'https://nick-rae.kit.com/899d974875?layout=inline#form'
  ]);
  e.window.testAPI.preservePplAttribution();
  const urls = links.map(link => new URL(link.href));
  urls.forEach(url => {
    assert.equal(url.searchParams.get('utm_source'), 'youtube');
    assert.equal(url.searchParams.get('utm_medium'), 'video');
    assert.equal(url.searchParams.get('utm_campaign'), 'free_ppl_cards');
    assert.equal(url.searchParams.get('utm_content'), 'laxHqAqtRIg');
    assert(!url.searchParams.has('email'));assert(!url.searchParams.has('token'));assert(!url.searchParams.has('utm_term'));
  });
  assert.equal(urls[0].searchParams.get('sort'), 'recent');assert.equal(urls[0].hash, '#articles');
  assert.equal(urls[1].hash, '#free-ppl-cards');
  assert.equal(urls[2].searchParams.get('layout'), 'inline');assert.equal(urls[2].hash, '#form');
  assert.equal(e.scripts.length, 0);assert.equal(e.allEvents().length, 0);
});
test('X article campaign survives local and hosted-form navigation without storage or Google consent', () => {
  const e = environment({initialConsent: 'deny'});
  e.window.location.search = '?' + xArticleCampaignQuery + '&email=secret%40example.com&token=private-token&utm_term=private-keyword';
  e.window.localStorage = {getItem() {throw Error('Attribution must not read storage');}, setItem() {throw Error('Attribution must not write storage');}};
  const links = attributionLinks(e, [
    '/?view=home', '/aviation-workbooks/private-pilot/#free-ppl-cards',
    'https://nick-rae.kit.com/899d974875#form'
  ]);
  e.window.testAPI.preservePplAttribution();
  links.forEach(link => {
    const url = new URL(link.href);
    assert.deepEqual([...url.searchParams].filter(([key]) => key.startsWith('utm_')), [...new URLSearchParams(xArticleCampaignQuery)]);
    assert(!url.searchParams.has('email'));assert(!url.searchParams.has('token'));
  });
  assert.equal(new URL(links[0].href).searchParams.get('view'), 'home');
  assert.equal(new URL(links[1].href).hash, '#free-ppl-cards');
  assert.equal(new URL(links[2].href).hash, '#form');
  assert.equal(e.scripts.length, 0);assert.equal(e.allEvents().length, 0);
});
test('Campaign forwarding preserves explicit destination campaigns, fragments, downloads and external links', () => {
  const e = environment();e.window.location.search = '?' + pplCampaignQuery;
  const hrefs = [
    '/blog/?utm_source=kit&utm_medium=email&utm_campaign=another#article',
    '/blog/?utm_content=intentional', '#free-ppl-cards',
    '/assets/free-ppl-oral-scenario-cards.pdf',
    'https://example.com/page/', 'https://nicholasrae.gumroad.com/l/ppl',
    'https://nick-rae.kit.com/other-form', 'mailto:nick@nickrae.net',
    'https://nick-rae.kit.com.evil.example/899d974875'
  ];
  const links = attributionLinks(e, hrefs);
  const before = links.map(link => link.href);
  e.window.testAPI.preservePplAttribution();
  assert.deepEqual(links.map(link => link.href), before);
  const download = attributionLinks(e, ['/blog/checkride-prep-guide.html']);
  download[0].hasAttribute = name => name === 'download';
  const beforeDownload = download[0].href;
  e.window.testAPI.preservePplAttribution();assert.equal(download[0].href, beforeDownload);
});
test('Unknown, missing, duplicate and personal campaign values never propagate or enter Google config', () => {
  for (const query of [
    '', 'utm_source=youtube',
    pplCampaignQuery.replace('youtube', 'secret@example.com'),
    pplCampaignQuery.replace('video', 'secret-value'),
    pplCampaignQuery.replace('free_ppl_cards', 'private-campaign'),
    pplCampaignQuery.replace('laxHqAqtRIg', 'secret@example.com'),
    pplCampaignQuery + '&utm_source=youtube',
    pplCampaignQuery + '&utm_content=mZdwer_KGV0'
  ]) {
    const e = environment();e.window.location.search = '?' + query;
    const links = attributionLinks(e, ['/aviation-workbooks/private-pilot/#free-ppl-cards']);
    const before = links[0].href;
    e.window.testAPI.preservePplAttribution();assert.equal(links[0].href, before, query);
    e.window.NickRaePrivacy.allow();
    e.commands('config').forEach(config => {
      assert(!Object.keys(config[2]).some(key => key.startsWith('campaign_')), query);
    });
    assert(!JSON.stringify(e.allEvents()).includes('secret'));
  }
});
test('Campaign source, medium and content cannot be mixed between X and YouTube', () => {
  const invalid = [
    xArticleCampaignQuery.replace('social', 'video'),
    xArticleCampaignQuery.replace('utm_source=x', 'utm_source=youtube'),
    pplCampaignQuery.replace('video', 'social'),
    pplCampaignQuery.replace('laxHqAqtRIg', 'flight_funded_article'),
    xArticleCampaignQuery.replace('free_ppl_cards', 'another_campaign'),
    xArticleCampaignQuery.replace('flight_funded_article', 'secret@example.com'),
    ...['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'].flatMap(key => {
      const query = new URLSearchParams(xArticleCampaignQuery);
      const value = query.get(key);query.delete(key);
      return [query.toString(), xArticleCampaignQuery + '&' + key + '=' + value];
    }),
    ...['laxHqAqtRIg','mZdwer_KGV0','Uuo15pRmiQI','vaPO0eD5SIo','k5icun6orDQ','1QZxKtL2uz0','channel_profile']
      .map(content => xArticleCampaignQuery.replace('flight_funded_article', content))
  ];
  for (const query of invalid) {
    const e = environment();e.window.location.search = '?' + query;
    const links = attributionLinks(e, ['/aviation-workbooks/private-pilot/#free-ppl-cards']);
    const before = links[0].href;
    e.window.testAPI.preservePplAttribution();assert.equal(links[0].href, before, query);
    e.window.testAPI.attachPplNativeAttribution();
    const f = nativeAttributionFixture(e);f.submit();
    assert.equal(f.fields.find(input => input.name === 'search').value, '', query);
    e.window.NickRaePrivacy.allow();
    assertSharedTag(e);
    e.commands('config').forEach(config => assert(!Object.keys(config[2]).some(key => key.startsWith('campaign_')), query));
  }
});
test('Known campaign reaches consent-gated Google through documented fields, with stripped URL fields', () => {
  const campaigns = ['laxHqAqtRIg','mZdwer_KGV0','Uuo15pRmiQI','vaPO0eD5SIo','k5icun6orDQ','1QZxKtL2uz0','channel_profile']
    .map(content => ({source:'youtube', medium:'video', content, query:pplCampaignQuery.replace('laxHqAqtRIg', content)}));
  campaigns.push({source:'x', medium:'social', content:'flight_funded_article', query:xArticleCampaignQuery});
  campaigns.push({source:'google', medium:'cpc', content:'ppl_search_v1', query:googleSearchCampaignQuery});
  for (const campaign of campaigns) {
    const e = environment();e.window.location.search = '?' + campaign.query + '&email=secret%40example.com';
    assert.equal(e.scripts.length, 0);assert.equal(e.commands('config').length, 0);
    e.window.NickRaePrivacy.allow();
    assertSharedTag(e);
    e.commands('config').forEach(config => {
      assert.equal(config[2].campaign_source, campaign.source);assert.equal(config[2].campaign_medium, campaign.medium);
      assert.equal(config[2].campaign_name, 'free_ppl_cards');assert.equal(config[2].campaign_content, campaign.content);
      assert.equal(config[2].page_location, 'https://nickrae.net/aviation-workbooks/private-pilot/');
    });
    assert(!JSON.stringify(e.allEvents()).includes('secret'));
  }
});
test('Published MedGuide newsletter attribution is consent-gated, exact and free of private URL values', () => {
  const e = environment();
  e.window.location = new URL('https://nickrae.net' + medguideNewsletterPath + '?' + medguideNewsletterQuery + '&email=secret%40example.com&token=private-token&utm_term=private-keyword#private-fragment');
  assert.equal(e.createdScripts.length, 0);assert.equal(e.commands('config').length, 0);assert.equal(e.allEvents().length, 0);
  e.window.NickRaePrivacy.allow();
  assertSharedTag(e);
  for (const command of [...e.commands('config'), ...e.commands('set')]) {
    const config = command[command.length - 1];
    assert.equal(config.campaign_source, 'pilot_ai_tools');assert.equal(config.campaign_medium, 'email');
    assert.equal(config.campaign_name, 'faa_medguide_20261022');assert.equal(config.campaign_content, 'companion_article');
    assert.equal(config.page_location, 'https://nickrae.net' + medguideNewsletterPath);
    assert.equal(config.page_referrer, 'https://example.com/article');
  }
  assert.deepEqual(e.allEvents().map(event => event.name), ['page_view']);
  const payload = JSON.stringify([...e.commands('config'), ...e.commands('set'), ...e.allEvents()]);
  for (const privateValue of ['secret', 'private-token', 'private-keyword', 'private-fragment', 'utm_']) assert(!payload.includes(privateValue), privateValue);
});
test('MedGuide attribution rejects missing, duplicate, malformed, unknown and wrong-page newsletter fields', () => {
  const fields = [...new URLSearchParams(medguideNewsletterQuery)];
  const invalidQueries = fields.flatMap(([key, value]) => {
    const missing = new URLSearchParams(medguideNewsletterQuery);missing.delete(key);
    const unknown = new URLSearchParams(medguideNewsletterQuery);unknown.set(key, 'secret@example.com');
    const empty = new URLSearchParams(medguideNewsletterQuery);empty.set(key, '');
    return [missing.toString(), medguideNewsletterQuery + '&' + key + '=' + value,
      medguideNewsletterQuery + '&' + key + '=secret%40example.com', unknown.toString(), empty.toString()];
  });
  invalidQueries.push(medguideNewsletterQuery.replace('pilot_ai_tools', 'Pilot_AI_Tools'), medguideNewsletterQuery.replace('companion_article', 'companion_article%ZZ'));
  const cases = invalidQueries.map(query => ({path: medguideNewsletterPath, query}));
  for (const path of ['/blog/', medguideNewsletterPath + '/', '/blog/pilot-ai-tools-directory.html', '/aviation-workbooks/private-pilot/']) cases.push({path, query: medguideNewsletterQuery});
  for (const {path, query} of cases) {
    const e = environment();e.window.location = new URL('https://nickrae.net' + path + '?' + query);
    e.window.NickRaePrivacy.allow();
    assertSharedTag(e);
    for (const command of [...e.commands('config'), ...e.commands('set')]) {
      const config = command[command.length - 1];
      assert(!Object.keys(config).some(key => key.startsWith('campaign_')), path + '?' + query);
      assert.equal(config.page_location, 'https://nickrae.net' + path);
    }
    assert(!JSON.stringify(e.allEvents()).includes('secret'));
  }
});
test('Revealing the homepage answer respects privacy padding without animation or a measurement event', () => {
  const e = environment({initialConsent: 'deny'});
  e.window.location = new URL('https://nickrae.net/');
  const moves = [];
  const answer = Object.assign(new Events(), {scrollIntoView: options => moves.push({...options})});
  e.document.getElementById = id => id === 'fuel-answer' ? answer : null;
  e.document.dispatchEvent({type: 'DOMContentLoaded'});
  assert.equal(moves.length, 0);
  for (const open of [true, false]) {
    answer.open = open;
    answer.dispatchEvent({type: 'toggle'});
  }
  assert.deepEqual(moves, [{block: 'nearest', behavior: 'instant'}]);
  assert.equal(e.allEvents().length, 0);
  assert.equal(e.createdScripts.length, 0);
});
test('MedGuide newsletter campaign does not propagate into PPL links or Kit attribution, and denial keeps measurement off', () => {
  const e = environment({initialConsent: 'deny'});
  e.window.location = new URL('https://nickrae.net' + medguideNewsletterPath + '?' + medguideNewsletterQuery + '&email=secret%40example.com');
  const links = attributionLinks(e, ['/aviation-workbooks/private-pilot/#free-ppl-cards', 'https://nick-rae.kit.com/899d974875']);
  const before = links.map(link => link.href);
  e.window.testAPI.preservePplAttribution();assert.deepEqual(links.map(link => link.href), before);
  e.window.testAPI.attachPplNativeAttribution();const f = nativeAttributionFixture(e);f.submit();
  const values = Object.fromEntries(f.fields.map(input => [input.name, input.value]));
  assert.equal(values.search, '');assert.equal(values.host, 'https://nickrae.net' + medguideNewsletterPath);
  e.document.dispatchEvent({type:'DOMContentLoaded'});
  assert.equal(e.createdScripts.length, 0);assert.equal(e.commands('config').length, 0);assert.equal(e.allEvents().length, 0);
  assert(!JSON.stringify(values).includes('secret'));
});
test('Denied measurement still preserves published campaign URLs without adding browser storage', () => {
  const e = environment({initialConsent: 'deny'});e.window.location.search = '?' + pplCampaignQuery;
  e.window.localStorage = {getItem() {throw Error('Attribution must not read storage');}, setItem() {throw Error('Attribution must not write storage');}};
  const links = attributionLinks(e, ['/aviation-workbooks/private-pilot/#free-ppl-cards']);
  e.window.testAPI.preservePplAttribution();
  assert.equal(new URL(links[0].href).searchParams.get('utm_source'), 'youtube');
  assert.equal(e.scripts.length, 0);assert.equal(e.allEvents().length, 0);
});
function nativeAttributionFixture(e, {uid = '899d974875', formId = '10042240', method = 'post', action = 'https://app.kit.com/forms/10042240/subscriptions'} = {}) {
  const fields = [];
  const createElement = e.document.createElement;
  e.document.createElement = tag => Object.assign(createElement(tag), {
    dataset: {},
    remove() {const i = fields.indexOf(this);if (i >= 0) fields.splice(i, 1);}
  });
  const form = Object.assign(new Events(), {
    method, action,
    matches: selector => selector === `form[data-uid="${uid}"][data-sv-form="${formId}"]`,
    appendChild(input) {fields.push(input);},
    querySelectorAll(selector) {
      if (selector === 'input[data-nickrae-native-attribution]') return fields.filter(input => input.dataset.nickraeNativeAttribution);
      const name = selector.match(/^input\[name="([a-z]+)"\]$/)?.[1];
      return fields.filter(input => input.name === name);
    }
  });
  Object.defineProperty(form, 'value', {get() {throw Error('Attribution must not read entered form values');}});
  const submit = (defaultPrevented = false) => {
    const event = {type: 'submit', target: form, defaultPrevented, preventCalls: 0,
      preventDefault() {this.defaultPrevented = true;this.preventCalls += 1;}};
    e.document.dispatchEvent(event);
    return event;
  };
  return {form, fields, submit};
}
test('Owned Google Search labels require permission and never override GPC', () => {
  for (const options of [{}, {initialConsent:'deny'}, {initialConsent:'allow',gpc:true}]) {
    const e=environment({...options,search:'?'+googleSearchCampaignQuery});
    const links=attributionLinks(e,['/blog/','https://nick-rae.kit.com/899d974875']);
    const before=links.map(link=>link.href);
    e.window.testAPI.preservePplAttribution();
    e.window.testAPI.attachPplNativeAttribution();const f=nativeAttributionFixture(e);f.submit();
    assert.deepEqual(links.map(link=>link.href),before);
    const values=Object.fromEntries(f.fields.map(input=>[input.name,input.value]));
    assert.equal(values.search,'');assert.equal(values.host,'https://nickrae.net/aviation-workbooks/private-pilot/');
    if(options.gpc)e.window.NickRaePrivacy.allow();
    assert.equal(e.scripts.length,0);assert.equal(e.allEvents().length,0);
    assert(!JSON.stringify([...e.storage]).includes('ppl_search_v1'));
  }
});
test('Explicit and cross-tab grants forward only owned Google labels, leaving private data and store URLs untouched', () => {
  for(const grant of ['allow','storage']) {
    const e=environment({search:'?'+googleSearchCampaignQuery+'&gclid=synthetic-not-a-click&gbraid=private-braid&wbraid=private-braid&utm_term=private-keyword&email=secret%40example.com&token=private-token'});
    const links=attributionLinks(e,['/blog/?sort=recent#articles','https://nick-rae.kit.com/899d974875#form','https://www.amazon.com/dp/B0GN81JP9R','/blog/?utm_source=kit&utm_campaign=another']);
    const untouched=links.slice(2).map(link=>link.href);
    e.window.testAPI.preservePplAttribution();
    assert.equal(new URL(links[0].href).searchParams.has('utm_source'),false);
    if(grant==='allow')e.window.NickRaePrivacy.allow();
    else {
      e.window.localStorage.setItem('nickrae_analytics_consent_v1','allow');
      e.window.dispatchEvent({type:'storage',key:'nickrae_analytics_consent_v1'});
    }
    for(const link of links.slice(0,2)) {
      const url=new URL(link.href);
      assert.deepEqual([...url.searchParams].filter(([key])=>key.startsWith('utm_')),[...new URLSearchParams(googleSearchCampaignQuery)]);
      for(const key of ['email','token','utm_term','gclid','gbraid','wbraid'])assert(!url.searchParams.has(key));
    }
    assert.equal(new URL(links[0].href).searchParams.get('sort'),'recent');
    assert.equal(new URL(links[0].href).hash,'#articles');assert.equal(new URL(links[1].href).hash,'#form');
    assert.deepEqual(links.slice(2).map(link=>link.href),untouched);
    e.window.testAPI.attachPplNativeAttribution();const f=nativeAttributionFixture(e);f.submit();f.submit();
    const values=Object.fromEntries(f.fields.map(input=>[input.name,input.value]));
    assert.equal(values.search,'?'+googleSearchCampaignQuery);assert.equal(f.fields.length,3);
    for(const payload of [values,...e.commands('config').map(config=>config[2]),...e.allEvents().map(event=>event.params)]) {
      for(const forbidden of ['synthetic-not-a-click','private-braid','private-keyword','secret','private-token'])assert(!JSON.stringify(payload).includes(forbidden));
    }
    assert.deepEqual([...e.storage],[['nickrae_analytics_consent_v1','allow']]);
    assert.deepEqual(e.allEvents().map(event=>event.name),['page_view']);
    e.window.NickRaePrivacy.deny();f.submit();
    assert.equal(f.fields.find(input=>input.name==='search').value,'');
  }
});
test('Google link labels withdraw immediately without SDK initialization or a successful storage write', () => {
  for(const origin of ['http://localhost:8899','https://nickrae.net']) for(const action of ['deny','reset']) {
    const e=environment({origin,search:'?'+googleSearchCampaignQuery});
    const links=attributionLinks(e,['/?view=home#top','/privacy/','https://nick-rae.kit.com/899d974875?layout=inline#form']);
    const raw=links.map(link=>link.href);e.window.NickRaePrivacy.allow();
    assert(links.every(link=>new URL(link.href).searchParams.get('utm_source')==='google'));
    if(origin.startsWith('http:'))assert.equal(e.scripts.length,0);
    e.window.localStorage.setItem=()=>{throw Error('Storage blocked');};e.window.localStorage.removeItem=()=>{throw Error('Storage blocked');};
    e.window.NickRaePrivacy[action]();
    assert.deepEqual(links.map(link=>link.href),raw,origin+'/'+action);
    assert.equal(e.reloads.length,0,'Restoration must not depend on reload');
  }
});
test('Google link originals restore on cross-tab withdrawal, GPC focus and native gestures', () => {
  for(const change of ['storage','focus','pageshow','contextmenu','keydown','visibilitychange']) {
    const e=environment({search:'?'+googleSearchCampaignQuery});const links=attributionLinks(e,['/','/privacy/']);const raw=links.map(link=>link.href);
    e.window.testAPI.attachPplAmazonAttribution();e.window.NickRaePrivacy.allow();
    if(change==='storage') {e.window.localStorage.setItem('nickrae_analytics_consent_v1','deny');e.window.dispatchEvent({type:'storage',key:'nickrae_analytics_consent_v1'});}
    else {
      e.window.navigator.globalPrivacyControl=true;
      if(['focus','pageshow'].includes(change))e.window.dispatchEvent({type:change});
      else e.document.dispatchEvent({type:change,target:links[0]});
    }
    assert.deepEqual(links.map(link=>link.href),raw,change);
  }
});
test('Google withdrawal preserves pretagged campaigns and downstream custom edits', () => {
  const e=environment({search:'?'+googleSearchCampaignQuery});
  const links=attributionLinks(e,['/blog/?sort=recent#articles','/privacy/','/blog/?'+xArticleCampaignQuery,'https://nick-rae.kit.com/899d974875?utm_source=another']);
  const raw=links.map(link=>link.href);e.window.NickRaePrivacy.allow();
  const custom='https://nickrae.net/privacy/?owner=deliberate#notice';links[1].href=custom;
  e.window.NickRaePrivacy.deny();assert.deepEqual(links.map(link=>link.href),[raw[0],custom,raw[2],raw[3]]);
  e.window.NickRaePrivacy.allow();assert.equal(links[1].href,custom);assert.equal(links[2].href,raw[2]);assert.equal(links[3].href,raw[3]);
});
test('Delayed owned Google hosted-form navigation uses the restored URL after withdrawal or GPC', () => {
  for(const change of ['deny','gpc']) {
    const e=environment({search:'?'+googleSearchCampaignQuery});
    const links=attributionLinks(e,['https://nick-rae.kit.com/899d974875?layout=inline#form']);const raw=links[0].href;
    Object.assign(links[0],{dataset:{},closest() {return this;},matches:selector=>selector==='a[href]'});
    e.window.testAPI.attachGlobalTracking();e.window.NickRaePrivacy.allow();
    const click={type:'click',target:links[0],button:0,cancelable:true,defaultPrevented:false,preventDefault() {this.defaultPrevented=true;}};
    e.document.dispatchEvent(click);assert.equal(click.defaultPrevented,true);assert.equal(e.events()[0].name,'ppl_signup_fallback_click');
    if(change==='gpc')e.window.navigator.globalPrivacyControl=true;else e.window.NickRaePrivacy.deny();
    e.advanceTimers(250);e.events()[0].params.event_callback();assert.deepEqual(e.navigations,[raw]);
  }
});
test('Withdrawing Google measurement leaves the existing YouTube and X source-link contract unchanged', () => {
  for(const campaign of [pplCampaignQuery,xArticleCampaignQuery]) {
    const e=environment({search:'?'+campaign});const links=attributionLinks(e,['/privacy/']);
    e.window.NickRaePrivacy.allow();const forwarded=links[0].href;e.window.NickRaePrivacy.deny();
    assert.equal(links[0].href,forwarded);assert.equal(new URL(links[0].href).searchParams.get('utm_campaign'),'free_ppl_cards');
  }
});
test('Google Search tuple rejects missing, duplicate, mixed, unknown and personal values after permission', () => {
  const query=new URLSearchParams(googleSearchCampaignQuery);
  const invalid=[
    googleSearchCampaignQuery.replace('google','Google'),
    googleSearchCampaignQuery.replace('cpc','social'),
    googleSearchCampaignQuery.replace('free_ppl_cards','another_campaign'),
    googleSearchCampaignQuery.replace('ppl_search_v1','flight_funded_article'),
    googleSearchCampaignQuery.replace('ppl_search_v1','secret%40example.com'),
    ...[...query].flatMap(([key,value])=>{
      const missing=new URLSearchParams(query);missing.delete(key);
      return [missing.toString(),googleSearchCampaignQuery+'&'+key+'='+value];
    })
  ];
  for(const value of invalid) {
    const e=environment({search:'?'+value});const links=attributionLinks(e,['/blog/']);const before=links[0].href;
    e.window.NickRaePrivacy.allow();assert.equal(links[0].href,before,value);
    e.window.testAPI.attachPplNativeAttribution();const f=nativeAttributionFixture(e);f.submit();
    assert.equal(f.fields.find(input=>input.name==='search').value,'',value);
    e.commands('config').forEach(config=>assert(!Object.keys(config[2]).some(key=>key.startsWith('campaign_')),value));
  }
});
test('QA on a Google campaign landing has only local diagnostics and no Ads conversions', () => {
  const e=environment({search:'?analytics_test=1&'+googleSearchCampaignQuery+'&gclid=synthetic-not-a-click'});
  e.window.NickRaePrivacy.allow();
  assertLocalOnly(e);
  assert.deepEqual(e.diagnostics.map(event=>event.name),['page_view']);
  const params=e.diagnostics[0].params;
  assert.equal(params.page_location,'https://nickrae.net/aviation-workbooks/private-pilot/');
  assert(!JSON.stringify(params).includes('synthetic-not-a-click'));
  e.window.testAPI.attachPplNativeAttribution();const f=nativeAttributionFixture(e);f.submit();
  assert.equal(f.fields.find(input=>input.name==='search').value,'?'+googleSearchCampaignQuery);
  assert(!JSON.stringify(f.fields.map(input=>input.value)).includes('analytics_test'));
});
test('Native Kit POST includes sanitized campaign attribution without requiring Google consent', () => {
  const e = environment({initialConsent: 'deny'});e.window.testAPI.attachPplNativeAttribution();
  e.window.location.search = '?' + pplCampaignQuery + '&email=secret%40example.com&token=private-token';
  const f = nativeAttributionFixture(e);const event = f.submit();
  const values = Object.fromEntries(f.fields.map(input => [input.name, input.value]));
  assert.deepEqual(values, {
    host: 'https://nickrae.net/aviation-workbooks/private-pilot/?' + pplCampaignQuery,
    search: '?' + pplCampaignQuery,
    referrer: 'https://example.com/article'
  });
  assert(f.fields.every(input => input.type === 'hidden'));
  assert.equal(event.preventCalls, 0);
  assert(!JSON.stringify(values).includes('secret'));assert(!JSON.stringify(values).includes('private-token'));
  assert.equal(e.scripts.length, 0);assert.equal(e.allEvents().length, 0);
});
test('Native Kit POST records the X article campaign with no private query values or duplicate fields', () => {
  const e = environment({initialConsent: 'deny'});e.window.testAPI.attachPplNativeAttribution();
  e.window.location.search = '?' + xArticleCampaignQuery + '&email=secret%40example.com&token=private-token';
  const f = nativeAttributionFixture(e);f.submit();const event = f.submit();
  const values = Object.fromEntries(f.fields.map(input => [input.name, input.value]));
  assert.deepEqual(values, {
    host: 'https://nickrae.net/aviation-workbooks/private-pilot/?' + xArticleCampaignQuery,
    search: '?' + xArticleCampaignQuery,
    referrer: 'https://example.com/article'
  });
  assert.equal(f.fields.length, 3);assert(f.fields.every(input => input.type === 'hidden'));
  assert.equal(event.preventCalls, 0);assert.equal(event.defaultPrevented, false);
  assert.equal(e.scripts.length, 0);assert.equal(e.allEvents().length, 0);
});
test('SDK-handled submit receives no fallback duplicates, including after a canceled native attempt', () => {
  const e = environment();e.window.testAPI.attachPplNativeAttribution();
  e.window.location.search = '?' + pplCampaignQuery;
  const f = nativeAttributionFixture(e);f.submit(true);assert.equal(f.fields.length, 0);
  f.submit();assert.equal(f.fields.length, 3);
  f.submit();assert.equal(f.fields.length, 3);
  f.submit(true);assert.equal(f.fields.length, 0);
});
test('Capture removes stale fallback fields before synchronous SDK FormData and bubble leaves SDK metadata singular', () => {
  const e = environment();e.window.testAPI.attachPplNativeAttribution();
  e.window.location.search = '?' + pplCampaignQuery;
  const f = nativeAttributionFixture(e);f.submit();assert.equal(f.fields.length, 3);
  const vendor = {name:'vendor_field',value:'keep',dataset:{}};f.fields.push(vendor);
  const order = [];let sdkBody;
  e.document.addEventListener('submit', event => {
    order.push('capture');assert.equal(event.eventPhase, 1);
    assert.equal(f.fields.filter(input => input.dataset.nickraeNativeAttribution).length, 0);
  }, true);
  const sdkTarget = event => {
    order.push('target');assert.equal(event.eventPhase, 2);
    // Snapshot the successful inputs synchronously, as new FormData(form)
    // would, then append SDK metadata before any document bubble listener.
    sdkBody = new URLSearchParams(f.fields.map(input => [input.name,input.value]));
    assert.equal(sdkBody.has('host'), false);assert.equal(sdkBody.has('search'), false);assert.equal(sdkBody.has('referrer'), false);
    sdkBody.append('host', 'sdk-host');sdkBody.append('search', 'sdk-search');sdkBody.append('referrer', 'sdk-referrer');
    event.preventDefault();
  };
  f.form.addEventListener('submit', sdkTarget);
  e.document.addEventListener('submit', event => {order.push('bubble');assert.equal(event.eventPhase, 3);});
  const event = f.submit();
  assert.deepEqual(order, ['capture','target','bubble']);assert.equal(event.preventCalls, 1);
  for (const name of ['host','search','referrer']) assert.equal(sdkBody.getAll(name).length, 1);
  assert.equal(sdkBody.get('vendor_field'), 'keep');assert.deepEqual(f.fields, [vendor]);
  f.form.removeEventListener('submit', sdkTarget);order.length = 0;
  const nativeEvent = f.submit();
  assert.equal(nativeEvent.preventCalls, 0);assert.equal(f.fields.length, 4);
  assert.equal(f.fields.filter(input => input.dataset.nickraeNativeAttribution).length, 3);
  assert.equal(vendor.value, 'keep');
});
test('Fallback only enhances the exact approved native POST form and preserves future vendor fields', () => {
  for (const config of [
    {uid:'other'}, {formId:'42'}, {method:'get'},
    {action:'https://example.com/forms/10042240/subscriptions'},
    {action:'https://app.kit.com/forms/42/subscriptions'}
  ]) {
    const e = environment();e.window.testAPI.attachPplNativeAttribution();
    const f = nativeAttributionFixture(e, config);f.submit();assert.equal(f.fields.length, 0);
  }
  const e = environment();e.window.testAPI.attachPplNativeAttribution();
  const f = nativeAttributionFixture(e);const vendor = {name:'host',value:'vendor-value',dataset:{}};
  f.fields.push(vendor);f.submit();
  assert.equal(f.fields.filter(input => input.name === 'host').length, 1);
  assert.equal(vendor.value, 'vendor-value');
});
test('Untagged or unrecognized native signups contain no arbitrary campaign or URL query fields', () => {
  for (const query of ['?email=secret%40example.com', '?' + pplCampaignQuery.replace('laxHqAqtRIg','secret@example.com')]) {
    const e = environment();e.window.testAPI.attachPplNativeAttribution();e.window.location.search = query;
    const f = nativeAttributionFixture(e);f.submit();
    const values = Object.fromEntries(f.fields.map(input => [input.name,input.value]));
    assert.equal(values.search, '');assert(!JSON.stringify(values).includes('secret'));
    assert.equal(values.host, 'https://nickrae.net/aviation-workbooks/private-pilot/');
  }
});
test('Localhost, loopback, dev hosts and insecure HTTP never load production measurement', () => {
  for (const origin of ['http://localhost:8080','http://127.0.0.1:8080','https://preview.nickrae.net','http://nickrae.net']) for (const search of ['', '?analytics_test=1']) {
    const e=environment({origin,search});e.window.testAPI.attachGlobalTracking();e.window.NickRaePrivacy.allow();
    e.click('https://www.amazon.com/dp/B0GN81JP9R');
    assert.equal(e.scripts.length,0,origin);assert.equal(e.events().length,0,origin);
  }
});
function assertLocalOnly(e) {
  assert.equal(e.window.NickRaeMeasurement.testMode, true);
  assert.equal(e.window['ga-disable-' + TEST_GA4_ID], true);
  assert.equal(e.window.gtag, undefined);
  assert.equal(e.window.dataLayer, undefined);
  assert.equal(e.createdScripts.length, 0);
  for (const {params} of e.diagnostics) {
    assert.equal(params.test_traffic, 'yes');
    assert.equal(params.traffic_type, 'internal');
    assert.equal(params.debug_mode, true);
    for (const key of ['send_to', 'event_callback', 'event_timeout']) assert(!Object.hasOwn(params, key));
    assert(!/analytics_test|secret/.test(JSON.stringify(params)));
  }
}
test('Test mode keeps labeled diagnostics on the page, with no Google script, queue or click delay', () => {
  for (const origin of ['https://nickrae.net','https://www.nickrae.net']) {
    const e=environment({origin,search:'?analytics_test=1&email=secret%40example.com'});
    e.window.testAPI.attachGlobalTracking();
    e.window.NickRaePrivacy.allow();
    assert.equal(e.click('https://www.amazon.com/dp/B0GN81JP9R').preventCalls,0);
    e.window.NickRaeMeasurement.track('flight_hour_calculator_use',{test_traffic:'no',traffic_type:'external',debug_mode:false});
    assert.deepEqual(e.diagnostics.map(x=>x.name),['page_view','amazon_click','flight_hour_calculator_use']);
    assertLocalOnly(e);
    assert.deepEqual([...e.storage.keys()],['nickrae_analytics_consent_v1']);
    assert.deepEqual([...e.session],[['nickrae_analytics_test_v1','1']]);
  }
});
test('A marker before consent protects the next page, reload and campaign landing without modifying ordinary tabs', () => {
  const first=environment({search:'?analytics_test=1'});
  assertLocalOnly(first);
  assert.equal(first.diagnostics.length,0);
  for (const search of ['', '?q=secret', '?analytics_test=1&analytics_test=0', '?'+googleSearchCampaignQuery]) {
    const next=environment({session:first.session,search,allowed:true});
    const f=amazonLinkFixture(next);
    next.document.dispatchEvent({type:'DOMContentLoaded'});
    assert.equal(f.links[0].href,f.raw[0]);
    assert.deepEqual(next.diagnostics.map(x=>x.name),['page_view']);
    assertLocalOnly(next);
  }
  const normal=environment({allowed:true});
  normal.document.dispatchEvent({type:'DOMContentLoaded'});
  assert.equal(normal.window.NickRaeMeasurement.testMode,false);
  assert.equal(normal.allEvents()[0].params.test_traffic,'no');
  assert.equal(normal.diagnostics.length,0);
  assert.equal(normal.session.size,0);
});
test('Blocked tab storage does not allow a Google load or break the page', () => {
  const blocked=()=>{throw new Error('Storage disabled');};
  for (const search of ['', '?analytics_test=1']) {
    const e=environment({session:{get:blocked,set:blocked},allowed:true,search});
    e.document.dispatchEvent({type:'DOMContentLoaded'});
    assertLocalOnly(e);
  }
});
test('Full or silently unwritable session storage keeps Google off even on a following clean URL', () => {
  for (const set of [() => { throw Error('quota'); }, () => {}]) {
    const session={get:()=>null,set,delete:()=>{}};
    const first=environment({session,search:'?analytics_test=1',allowed:true});
    first.document.dispatchEvent({type:'DOMContentLoaded'});
    assertLocalOnly(first);
    const follow=environment({session,search:'',allowed:true});
    follow.document.dispatchEvent({type:'DOMContentLoaded'});
    assert.equal(follow.createdScripts.length,0);
    assert.equal(follow.window.dataLayer,undefined);
    assert.equal(follow.window['ga-disable-' + TEST_GA4_ID],true);
  }
});
test('Restoring a pre-test page from history disables its active tag and reloads in test mode', () => {
  const e=environment({allowed:true});
  e.document.dispatchEvent({type:'DOMContentLoaded'});
  assert.equal(e.allEvents().length,1);
  e.window.dispatchEvent({type:'pageshow',persisted:true});
  assert.equal(e.reloads.length,0);
  environment({search:'?analytics_test=1',session:e.session});
  e.window.dispatchEvent({type:'pageshow',persisted:true});
  assert.equal(e.reloads.length,1);
  assert.equal(e.reloads[0].disabled,true);
  assert.equal(e.window.NickRaeMeasurement.track('amazon_click'),false);
  assert.equal(e.allEvents().length,1);
});
test('Absent, malformed or duplicate QA markers keep ordinary traffic non-test without debug/internal labels', () => {
  for(const search of ['', '?analytics_test=0','?analytics_test=true','?analytics_test=01','?analytics_test=','?ANALYTICS_TEST=1','?analytics_test[]=1','?analytics_test=1&analytics_test=1','?analytics_test=1&analytics_test=0','?analytics_test=1%20']) {
    const e=environment({search});e.window.NickRaePrivacy.allow();
    assert.equal(new URL(e.scripts[0].src).searchParams.get('id'),'AW-18126210838',search);
    assertSharedTag(e);
    for(const payload of [e.commands('set')[0][1],...e.commands('config').map(x=>x[2]),...e.allEvents().map(x=>x.params)]) {
      assert.equal(payload.test_traffic,'no',search);assert(!Object.hasOwn(payload,'traffic_type'));assert(!Object.hasOwn(payload,'debug_mode'));
    }
    assert.equal(e.commands('consent').at(-1)[2].ad_storage,'granted');
  }
});
test('QA marker never overrides missing/denied consent, GPC, or an invalid GA4 destination', () => {
  for(const search of ['', '?analytics_test=1']) {
    for(const initialConsent of [null,'deny']) {
      const e=environment({search,initialConsent});e.window.testAPI.attachGlobalTracking();
      if(initialConsent!==null)e.document.dispatchEvent({type:'DOMContentLoaded'});
      e.click('https://www.amazon.com/dp/B0GN81JP9R');
      assert.equal(e.scripts.length,0);assert.equal(e.allEvents().length,0);assert.equal(e.diagnostics.length,0);
    }
    const e=environment({search,gpc:true,initialConsent:'allow'});
    e.document.dispatchEvent({type:'DOMContentLoaded'});e.window.NickRaePrivacy.allow();
    assert.equal(e.scripts.length,0);assert.equal(e.allEvents().length,0);assert.equal(e.window.NickRaeMeasurement.track('flight_hour_calculator_use'),false);
  }
  for(const ga4Id of [null,'','AW-18126210838','G-bad-id']) {
    const e=environment({search:'?analytics_test=1',ga4Id});e.window.NickRaePrivacy.allow();
    assert.equal(e.createdScripts.length,0);assert.equal(e.commands('config').length,0);assert.equal(e.allEvents().length,0);
  }
});
test('GPC blocks a pending loader and subsequent custom measurement if enabled before activation', () => {
  const e=environment({autoLoad:false});e.window.NickRaePrivacy.allow();
  e.window.navigator.globalPrivacyControl=true;e.finishLoading();
  assert.equal(e.commands('config').length,0);assert.equal(e.allEvents().length,0);
  assert.equal(e.window.NickRaeMeasurement.track('flight_hour_calculator_use'),false);
  const active=environment();active.window.NickRaePrivacy.allow();
  active.window.navigator.globalPrivacyControl=true;
  assert.equal(active.window.NickRaeMeasurement.track('flight_hour_calculator_use'),false);
  assert.equal(active.allEvents().length,1);
});
test('Withdrawing and restoring consent, GPC and cross-tab changes never start Google during QA', () => {
  const e=environment({search:'?analytics_test=1'});
  e.window.NickRaePrivacy.allow();
  e.window.NickRaePrivacy.deny();
  assert.equal(e.window.NickRaeMeasurement.track('test_after_deny'),false);
  e.window.NickRaePrivacy.allow();
  e.window.NickRaePrivacy.allow();
  e.window.dispatchEvent({type:'storage',key:'nickrae_analytics_consent_v1'});
  assert(e.window.NickRaeMeasurement.track('amazon_click'));
  e.window.navigator.globalPrivacyControl=true;
  assert.equal(e.window.NickRaeMeasurement.track('test_after_gpc'),false);
  assert.deepEqual(e.diagnostics.map(x=>x.name),['page_view','amazon_click']);
  assertLocalOnly(e);
});
test('QA marker stays out of forwarded links, Kit attribution and persistent storage while approved campaigns survive', () => {
  const e=environment({search:'?analytics_test=1&'+pplCampaignQuery+'&email=secret%40example.com'});
  const links=attributionLinks(e,['/blog/','/aviation-workbooks/private-pilot/#free-ppl-cards','https://nick-rae.kit.com/899d974875']);
  e.window.testAPI.preservePplAttribution();
  for(const link of links) {const url=new URL(link.href);assert(!url.searchParams.has('analytics_test'));assert.equal(url.searchParams.get('utm_source'),'youtube');}
  e.window.testAPI.attachPplNativeAttribution();const f=nativeAttributionFixture(e);f.submit();
  const values=Object.fromEntries(f.fields.map(input=>[input.name,input.value]));
  assert(!JSON.stringify(values).includes('analytics_test'));assert(!JSON.stringify(values).includes('secret'));
  assert.equal(new URLSearchParams(values.search).get('utm_source'),'youtube');
  assert.equal(e.storage.size,0);
});
test('Configure the shared Google tag once and route the page view and sample click only to GA4', () => {
  const e = environment();
  e.window.testAPI.attachGlobalTracking();
  e.window.NickRaePrivacy.allow();
  e.window.NickRaePrivacy.allow();
  e.click('https://nickrae.net/aviation-workbooks/private-pilot/#preview');
  assert.deepEqual(e.createdScripts.map(s => new URL(s.src).searchParams.get('id')), ['AW-18126210838']);
  assertSharedTag(e);
  assert.deepEqual(e.allEvents().map(x => x.name), ['page_view', 'workbook_preview_click']);
  for (const {params} of e.allEvents()) {
    assert.equal(params.send_to, TEST_GA4_ID);
    assert.equal(params.test_traffic, 'no');
  }
});
test('Allow loads once and strips URL/referrer query and fragment', () => {
  const e = environment();e.window.NickRaePrivacy.allow();e.window.NickRaePrivacy.allow();
  assert.equal(e.scripts.length, 1);
  const configs = e.commands('config');
  assertSharedTag(e);
  configs.forEach(config => {
    assert.equal(config[2].page_location, 'https://nickrae.net/aviation-workbooks/private-pilot/');
    assert.equal(config[2].page_referrer, 'https://example.com/article');
    assert.equal(config[2].send_page_view, false);
    assert.equal(config[2].allow_google_signals, false);
    assert.equal(config[2].allow_ad_personalization_signals, false);
  });
  assert.equal(e.commands('js').length,1);
  const globalConfig=e.commands('set')[0][1];assert.equal(globalConfig.send_page_view,false);
  const views=e.allEvents().filter(x=>x.name==='page_view');assert.equal(views.length,1);
  assert.equal(views[0].params.send_to,TEST_GA4_ID);
  assert.equal(views[0].params.page_location,'https://nickrae.net/aviation-workbooks/private-pilot/');
});
test('IFR article keeps the free pack first and tracks the Instrument sample separately', () => {
  const page = '/blog/ifr-oral-exam-scenarios.html';
  const html = fs.readFileSync(path.join(__dirname, '..', page), 'utf8');
  const links = html.match(/<a\b[^>]*data-placement="ifr-blog-hero"[^>]*>/g);
  assert.equal(links.length, 2);
  const hrefs = links.map(tag => new URL(tag.match(/href="([^"]+)"/)[1], 'https://nickrae.net' + page).href);
  assert.deepEqual(hrefs, ['https://nickrae.net/ifr-scenario-pack/', 'https://nickrae.net/aviation-workbooks/instrument-rating/#preview']);
  const data = Object.fromEntries(Array.from(links[1].matchAll(/data-(event|product|placement)="([^"]+)"/g), ([, k, v]) => [k, v]));
  const e = environment();
  e.window.location.pathname = page;
  e.window.testAPI.attachGlobalTracking();
  e.window.NickRaePrivacy.allow();
  e.click(hrefs[1], data);
  assert.deepEqual(e.events().map(x => [x.name, x.params.product, x.params.placement]),
    [['workbook_preview_click', 'instrument_workbook', 'ifr-blog-hero']]);
});
test('Home and detail readers keep the night follow-up separate from full samples', () => {
  const root = path.resolve(__dirname, '..');
  for (const [page, prefix] of [['/', 'home'], ['/aviation-workbooks/private-pilot/', 'workbook']]) {
    const html = fs.readFileSync(path.join(root, page, 'index.html'), 'utf8');
    const tags = html.match(/<a\b[^>]+>/g);
    const night = tags.filter(tag => tag.includes('class="night-link"'));
    const sample = tags.filter(tag => tag.includes('data-placement="' + prefix + '-reader-sample"'));
    assert.equal(night.length, 1);
    assert.equal(sample.length, 1);
    const data = tag => Object.fromEntries(Array.from(tag.matchAll(/data-(event|placement|product)="([^"]+)"/g), ([, k, v]) => [k,v]));
    const followUp = {href:night[0].match(/href="([^"]+)"/)[1], dataset:data(night[0])};
    const target = 'https://nickrae.net/aviation-workbooks/private-pilot/';
    assert.equal(new URL(followUp.href, 'https://nickrae.net' + page).href, target + '#night-flight');
    const expected = [['workbook_night_question_click', prefix + '-reader-night'], ['workbook_preview_click', prefix + '-reader-sample']];
    for (const qa of [false, true]) {
      const e = environment({search:qa ? '?analytics_test=1' : ''});
      e.window.location.pathname = page;
      e.window.testAPI.attachGlobalTracking();
      const exercise = () => {
        e.click(followUp.href, followUp.dataset);
        e.click(target + '#preview', {...data(sample[0]), product:'ppl_workbook'});
      };
      const results = () => qa ? e.diagnostics.filter(x => x.name !== 'page_view') : e.events();
      exercise();
      e.window.NickRaePrivacy.allow();
      assert.equal(results().length, 0, 'Consent cannot replay earlier reader clicks');
      exercise();
      assert.deepEqual(results().map(x => [x.name, x.params.placement]), expected);
      for (const event of results()) {
        assert.equal(event.params.product, 'ppl_workbook');
        assert.equal(event.params.send_to, qa ? undefined : TEST_GA4_ID);
      }
      if (qa) assert.equal(e.allEvents().length, 0);
    }
  }
});
test('One event per CTA click, including previously untagged previews and products', () => {
  const e = environment();e.window.testAPI.attachGlobalTracking();e.window.NickRaePrivacy.allow();
  const rows = [
    ['https://www.amazon.com/dp/B0GN81JP9R?email=secret@example.com', {}, 'amazon_click'],
    ['https://nickrae.net/aviation-workbooks/commercial-pilot/', {}, 'product_detail_click'],
    ['https://nickrae.net/aviation-workbooks/private-pilot/#preview', {}, 'workbook_preview_click'],
    ['https://nickrae.net/assets/workbooks/previews/private-pilot-question.webp', {}, 'workbook_preview_open'],
    ['https://nickrae.net/assets/workbook-previews/commercial-pilot-sample.pdf', {}, 'workbook_sample_download'],
    ['https://nick-rae.kit.com/899d974875', {}, 'ppl_signup_fallback_click'],
    ['https://nickrae.net/#free-ppl-cards', {}, 'ppl_signup_click'],
    ['https://nicholasrae.gumroad.com/l/openclaw-playbook?wanted=true', {track:'checkout',placement:'hero-primary'}, 'openclaw_checkout_click'],
    ['https://nickrae.net/aviation-workbooks/#instrument-sample', {event:'workbook_sample_view'}, 'workbook_preview_click']
  ];
  rows.forEach(([href, data, expected], i) => {
    e.click(href, data, 'secret@example.com');assert.equal(e.events().length, i+1);assert.equal(e.events().at(-1).name, expected);assert.equal(e.events().at(-1).params.send_to,TEST_GA4_ID);
  });
  const payload = JSON.stringify(e.events());
  assert(!payload.includes('secret@'));assert(!payload.includes('private-token'));assert(!payload.includes('wanted='));
  e.click('mailto:secret@example.com');assert.equal(e.events().length, rows.length);
});
test('Both scenarios links go directly to the homepage signup and measure only consented clicks', () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../ppl-oral-exam-scenarios/index.html'), 'utf8');
  const links = html.match(/<a\b[^>]+>/g).filter(tag => tag.includes('#free-ppl-cards'));
  assert.equal(links.length, 2);
  for (const [i, tag] of links.entries()) {
    const href = tag.match(/href="([^"]+)"/)[1];
    assert.equal(href, '/#free-ppl-cards');
    const dataset = Object.fromEntries(
      Array.from(tag.matchAll(/data-(event|product|placement)="([^"]+)"/g), ([, key, value]) => [key, value])
    );
    const e = environment({search: '?' + pplCampaignQuery + '&email=secret%40example.com'});
    e.window.location.pathname = '/ppl-oral-exam-scenarios/';
    const [link] = attributionLinks(e, [href]);
    e.window.testAPI.attachGlobalTracking();
    e.window.testAPI.preservePplAttribution();
    assert.equal(link.href, 'https://nickrae.net/?' + pplCampaignQuery + '#free-ppl-cards');
    assert.equal(e.click(link.href, dataset).preventCalls, 0);
    assert.equal(e.events().length, 0);
    e.window.NickRaePrivacy.allow();
    assert.equal(e.click(link.href, dataset).preventCalls, 0);
    assert.deepEqual(e.events().map(evt => evt.name), ['ppl_signup_click']);
    const {params} = e.events()[0];
    assert.equal(params.product, 'free_ppl_cards');
    assert.equal(params.page_path, '/ppl-oral-exam-scenarios/');
    assert.equal(params.placement, ['scenarios-top', 'scenarios-end'][i]);
    assert.equal(params.link_url, 'https://nickrae.net/');
  }
});
test('Flight Funded Ko-fi link sends one consented GA4 event while retaining native new-tab navigation', () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../flight-funded/index.html'), 'utf8');
  const destination = 'https://ko-fi.com/nickrae/goal?g=0';
  const links = html.match(/<a\b[^>]+>/g).filter(tag => tag.includes('href="' + destination + '"'));
  assert.equal(links.length, 1);
  assert.ok(links[0].includes('target="_blank"') && links[0].includes('rel="noopener"'));
  const dataset = Object.fromEntries(
    Array.from(links[0].matchAll(/data-(event|product|placement)="([^"]+)"/g), ([, key, value]) => [key, value])
  );
  for (const [search, label] of [['', 'no'], ['?analytics_test=1', 'yes']]) {
    const e = environment({search});
    const clicks = () => label === 'yes' ? e.diagnostics.filter(x=>x.name!=='page_view') : e.events();
    e.window.location.pathname = '/flight-funded/';
    e.window.testAPI.attachGlobalTracking();
    const click = () => e.click(destination, dataset, 'Support the 500-hour goal on Ko-fi', {
      attributes: {target: '_blank', rel: 'noopener'}
    });
    assert.equal(click().preventCalls, 0);
    assert.equal(clicks().length, 0);

    e.window.NickRaePrivacy.allow();
    assert.equal(clicks().length, 0, 'Consent does not replay the earlier click');
    assert.equal(click().preventCalls, 0);
    assert.deepEqual(clicks().map(event => event.name), ['kofi_goal_click']);
    const {params} = clicks()[0];
    if (label === 'yes') assertLocalOnly(e);
    else assert.equal(params.send_to, TEST_GA4_ID);
    assert.equal(params.page_path, '/flight-funded/');
    assert.equal(params.destination_host, 'ko-fi.com');
    assert.equal(params.link_url, 'https://ko-fi.com/nickrae/goal');
    assert.equal(params.product, 'flight_funded');
    assert.equal(params.placement, 'flight-funded-progress');
    assert.equal(params.test_traffic, label);
    assert.equal(params.traffic_type, label === 'yes' ? 'internal' : undefined);
    assert.equal(params.debug_mode, label === 'yes' ? true : undefined);
    assert.equal(e.timers.size, 0);
    assert.deepEqual(e.navigations, [], 'The browser handles the new tab without assigning the source window');
  }
});
test('Consented same-tab outbound waits for processing and navigates once with the original URL', () => {
  const e=environment();e.window.testAPI.attachGlobalTracking();e.window.NickRaePrivacy.allow();
  const destination='https://www.amazon.com/dp/B0GN81JP9R?tag=retailer&email=secret@example.com#format';
  const click=e.click(destination,{product:'ppl_workbook',placement:'private-pilot-hero'});
  assert.equal(click.preventCalls,1);assert.equal(e.navigations.length,0);assert.equal(e.timers.size,1);
  assert.equal(e.events().length,1);const event=e.events()[0];
  assert.equal(event.name,'amazon_click');assert.equal(event.params.event_timeout,250);
  assert.equal(event.params.link_url,'https://www.amazon.com/dp/B0GN81JP9R');
  assert.equal(event.params.send_to,TEST_GA4_ID);assert(!JSON.stringify(event).includes('secret'));
  event.params.event_callback();event.params.event_callback();e.advanceTimers(250);
  assert.deepEqual(e.navigations,[destination]);assert.equal(e.timers.size,0);assert.equal(e.events().length,1);
});
test('A suppressed outbound callback releases navigation at 250 ms and ignores late callbacks', () => {
  const e=environment();e.window.testAPI.attachGlobalTracking();e.window.NickRaePrivacy.allow();
  const destination='https://nicholasrae.gumroad.com/l/openclaw-playbook?landing_utm_source=test#checkout';
  e.click(destination,{track:'checkout'});const callback=e.events()[0].params.event_callback;
  e.advanceTimers(249);assert.equal(e.navigations.length,0);
  e.advanceTimers(1);assert.deepEqual(e.navigations,[destination]);
  callback();callback();e.advanceTimers(1000);
  assert.equal(e.navigations.length,1);assert.equal(e.events().length,1);assert.equal(e.timers.size,0);
});
test('Synchronous processing or a throwing tag cannot double-navigate or strand a link', () => {
  for(const behavior of ['synchronous','throw']) {
    const e=environment();e.window.testAPI.attachGlobalTracking();e.window.NickRaePrivacy.allow();
    const original=e.window.gtag;
    e.window.gtag=(...args)=>{
      assert.equal(e.timers.size,1,'Fallback must be armed before handing the event to the SDK');
      if(behavior==='throw')throw Error('SDK unavailable');
      original(...args);args[2].event_callback();args[2].event_callback();
    };
    const destination='https://www.amazon.com/dp/B0GN81JP9R';
    const click=e.click(destination);assert.equal(click.preventCalls,1);
    assert.deepEqual(e.navigations,[destination]);e.advanceTimers(250);
    assert.equal(e.navigations.length,1);assert.equal(e.timers.size,0);
    assert.equal(e.events().length,behavior==='throw'?0:1);
  }
});
test('Modified, canceled, internal, download, new-tab and custom anchor behavior stays native', () => {
  const external='https://www.amazon.com/dp/B0GN81JP9R';
  const cases=[
    {event:{metaKey:true}},{event:{ctrlKey:true}},{event:{shiftKey:true}},{event:{altKey:true}},
    {event:{button:1}},{event:{button:2}},{event:{cancelable:false}},{event:{defaultPrevented:true}},
    {attributes:{target:'_blank'}},{attributes:{target:'_parent'}},{attributes:{target:'_top'}},{attributes:{target:'named-window'}},
    {attributes:{download:''}},{attributes:{onclick:'customHandler()'}},{onclick() {}},
    {attributes:{rel:'nofollow noreferrer'}},{attributes:{referrerpolicy:'no-referrer'}},
    {attributes:{ping:'/ping'}},{attributes:{attributionsrc:'/attribution'}},
    {baseTarget:'_blank'},{tag:'button'},
    {href:'https://nickrae.net/aviation-workbooks/commercial-pilot/'},
    {href:'https://nickrae.net/aviation-workbooks/private-pilot/#preview'},
    {href:'https://nickrae.net/assets/workbook-previews/commercial-pilot-sample.pdf'},
    {href:'mailto:hello@example.com'}
  ];
  for(const options of cases) {
    const e=environment({baseTarget:options.baseTarget});e.window.testAPI.attachGlobalTracking();e.window.NickRaePrivacy.allow();
    const click=e.click(options.href || external,{},'',options);
    assert.equal(click.preventCalls,0,JSON.stringify(options));assert.equal(e.timers.size,0);
    assert.equal(e.navigations.length,0);assert(e.events().every(x=>!('event_callback' in x.params)));
  }
  // An explicit same-tab target overrides an inherited new-tab target.
  const e=environment({baseTarget:'_blank'});e.window.testAPI.attachGlobalTracking();e.window.NickRaePrivacy.allow();
  assert.equal(e.click(external,{},'',{attributes:{target:'_self'}}).preventCalls,1);
});
test('Necessary-only, unavailable, unconfigured and local measurement never delays navigation', () => {
  for(const mode of ['fresh','denied','loading','withdrawn','unconfigured','local']) {
    const e=environment({autoLoad:mode!=='loading',ga4Id:mode==='unconfigured'?null:TEST_GA4_ID,
      origin:mode==='local'?'http://localhost:8080':'https://nickrae.net'});
    e.window.testAPI.attachGlobalTracking();
    if(mode!=='fresh' && mode!=='denied')e.window.NickRaePrivacy.allow();
    if(mode==='denied' || mode==='withdrawn')e.window.NickRaePrivacy.deny();
    const click=e.click('https://www.amazon.com/dp/B0GN81JP9R');
    assert.equal(click.preventCalls,0,mode);assert.equal(e.timers.size,0,mode);
    assert.equal(e.navigations.length,0,mode);assert.equal(e.events().length,0,mode);
  }
});
test('Withdrawal stops clicks, disables Google and clears cookies before requesting one reload', () => {
  const e = environment();e.window.testAPI.attachGlobalTracking();e.window.NickRaePrivacy.allow();
  e.click('https://www.amazon.com/dp/B0GN81JP9R');e.window.NickRaePrivacy.deny();
  e.click('https://www.amazon.com/dp/B0GN81JP9R');assert.equal(e.events().length, 1);
  assert.equal(e.scripts.length, 0);assert(e.cookieWrites.some(v => v.startsWith('_ga=;')));
  assert.equal(e.window[`ga-disable-${TEST_GA4_ID}`],true);
  assert.equal(e.commands('consent').at(-1)[1],'update');
  assert.equal(e.commands('consent').at(-1)[2].analytics_storage,'denied');
  assert.equal(e.reloads.length,1);
  const state=e.reloads[0];assert.equal(state.consent,'deny');assert.equal(state.savedConsent,'deny');
  assert.equal(state.disabled,true);assert.equal(state.scriptCount,0);assert(state.clearedCookies>0);
  assert.equal(state.lastConsent.ad_storage,'denied');assert.equal(state.lastConsent.analytics_storage,'denied');
  e.window.NickRaePrivacy.deny();assert.equal(e.reloads.length,1);
});
test('Form impression requires visibility and consent, and fires once per placement', () => {
  const e = environment(), f = signupFixture();f.form.hidden = true;
  e.window.testAPI.measurePplSignup(f.signup, 0);e.window.NickRaePrivacy.allow();assert.equal(e.events().length,0);
  f.form.hidden=false;e.intersections[0].fn();e.intersections[0].fn();
  assert.deepEqual(e.events().map(x=>x.name),['ppl_form_view']);
  assert.equal(e.events()[0].params.placement, '/aviation-workbooks/private-pilot/:ppl-1');
});
test('Submit is an attempt; completion signal plus NEW visible success means acceptance once', () => {
  const e = environment(),f=signupFixture();e.window.testAPI.measurePplSignup(f.signup,0);e.window.NickRaePrivacy.allow();
  f.submit();e.observers[0].fn();assert.equal(e.events().filter(x=>x.name==='ppl_form_accepted').length,0);
  f.complete();e.observers[0].fn();assert.equal(e.events().filter(x=>x.name==='ppl_form_accepted').length,0);
  const success=f.addSuccess(true);e.observers[0].fn();assert.equal(e.events().filter(x=>x.name==='ppl_form_accepted').length,0);
  success.hidden=false;e.observers[0].fn();e.observers[0].fn();
  assert.deepEqual(e.events().map(x=>x.name),['ppl_form_view','ppl_form_submit','ppl_form_accepted']);
  assert(!JSON.stringify(e.events()).includes('email'));
});
test('Kit PDF redirect records acceptance once before navigating and honors withdrawal', () => {
  const afterSubscribe = {
    action: 'redirect',
    redirect_url: 'https://nickrae.net/assets/free-ppl-oral-scenario-cards.pdf'
  };
  for (const allow of [true, false]) {
    const e = environment(), f = signupFixture(afterSubscribe);
    e.window.testAPI.measurePplSignup(f.signup, 0);
    e.window.NickRaePrivacy.allow();
    f.complete();
    assert.equal(e.events().filter(x => x.name === 'ppl_form_accepted').length, 0);
    f.submit();
    if (!allow) e.window.NickRaePrivacy.deny();
    f.complete();
    f.complete();
    assert.equal(e.events().filter(x => x.name === 'ppl_form_accepted').length, allow ? 1 : 0);
    assert(!JSON.stringify(e.events()).includes('email'));
  }
});
test('Pre-existing success, success without submit, and success without Kit completion are not acceptance', () => {
  for (const kind of ['existing','no-submit','no-completion']) {
    const e=environment(),f=signupFixture();if(kind==='existing')f.addSuccess();
    e.window.testAPI.measurePplSignup(f.signup,0);e.window.NickRaePrivacy.allow();
    if(kind!=='no-submit')f.submit();if(kind!=='no-completion')f.complete();
    if(kind!=='existing')f.addSuccess();e.observers[0].fn();
    assert.equal(e.events().filter(x=>x.name==='ppl_form_accepted').length,0,kind);
  }
});
test('Non-consented submit and a submit invalidated by withdrawal are never backfilled', () => {
  for(const kind of ['without-consent','withdraw']) {
    const e=environment(),f=signupFixture();e.window.testAPI.measurePplSignup(f.signup,0);
    if(kind==='withdraw')e.window.NickRaePrivacy.allow();f.submit();
    if(kind==='withdraw')e.window.NickRaePrivacy.deny();
    e.window.NickRaePrivacy.allow();f.complete();f.addSuccess();e.observers[0].fn();
    assert.equal(e.events().filter(x=>x.name==='ppl_form_accepted').length,0,kind);
  }
});

test('Unset or invalid GA4 ID preserves Ads configuration without emitting custom or pageview events', () => {
  for (const ga4Id of [null, '', 'AW-18126210838', 'G-bad-id']) {
    const e=environment({ga4Id});e.window.testAPI.attachGlobalTracking();e.window.NickRaePrivacy.allow();
    e.click('https://www.amazon.com/dp/B0GN81JP9R');
    assert.equal(e.window.NickRaeMeasurement.track('flight_hour_calculator_use'),false);
    assert.deepEqual(e.commands('config').map(x=>x[1]),['AW-18126210838']);
    assert.equal(e.scripts.length,1);assert.equal(e.allEvents().length,0);
  }
});
test('Consent withdrawal during script loading cannot queue or replay custom events', () => {
  const e=environment({autoLoad:false});e.window.testAPI.attachGlobalTracking();e.window.NickRaePrivacy.allow();
  assert.equal(e.commands('config').length,0);assert.equal(e.commands('set').length,0);
  assert.equal(e.commands('consent')[0][2].ad_storage,'denied');
  assert.equal(e.commands('consent')[0][2].analytics_storage,'denied');
  e.click('https://www.amazon.com/dp/B0GN81JP9R');assert.equal(e.allEvents().length,0);
  e.window.NickRaePrivacy.deny();e.finishLoading();assert.equal(e.allEvents().length,0);
  assert.equal(e.commands('config').length,0);assert.equal(e.commands('set').length,0);
  assert(!e.commands('consent').some(x=>x[2].ad_storage==='granted'));
  assert.equal(e.window[`ga-disable-${TEST_GA4_ID}`],true);
  e.window.NickRaePrivacy.allow();
  assert.equal(e.createdScripts.length,1);assert.equal(e.scripts.length,1);
  assertSharedTag(e);
  assert.deepEqual(e.allEvents().map(x=>x.name),['page_view']);
  e.click('https://www.amazon.com/dp/B0GN81JP9R');assert.equal(e.events().length,1);
});
test('A regrant before navigation completes reuses the loader without duplicate pageviews or events', () => {
  const e=environment();e.window.testAPI.attachGlobalTracking();e.window.NickRaePrivacy.allow();
  const script=e.scripts[0];
  for(let i=0;i<3;i++) {
    e.window.NickRaePrivacy.deny();assert.equal(e.scripts.length,0);
    e.window.NickRaePrivacy.allow();assert.equal(e.scripts[0],script);
    assert.equal(e.window[`ga-disable-${TEST_GA4_ID}`],false);
    e.click('https://www.amazon.com/dp/B0GN81JP9R');
  }
  assert.equal(e.createdScripts.length,1);assertSharedTag(e);
  assert.equal(e.commands('js').length,1);
  assert.equal(e.allEvents().filter(x=>x.name==='page_view').length,1);
  assert.equal(e.events().length,3);
});
test('A failed loader can retry without reconfiguring or duplicating pageviews', () => {
  const e=environment({autoLoad:false});e.window.NickRaePrivacy.allow();
  e.scripts[0].onerror();assert.equal(e.scripts.length,0);assert.equal(e.allEvents().length,0);
  e.window.NickRaePrivacy.allow();e.finishLoading();
  assert.equal(e.createdScripts.length,2);assert.equal(e.scripts.length,1);
  assertSharedTag(e);assert.equal(e.allEvents().length,1);
});
test('Cross-tab withdrawal disables GA4 and invalidates a pending accepted form', () => {
  const e=environment(),f=signupFixture();e.window.testAPI.measurePplSignup(f.signup,0);
  e.window.NickRaePrivacy.allow();f.submit();
  e.window.localStorage.setItem('nickrae_analytics_consent_v1','deny');
  e.window.dispatchEvent({type:'storage',key:'nickrae_analytics_consent_v1'});
  assert.equal(e.window[`ga-disable-${TEST_GA4_ID}`],true);assert.equal(e.scripts.length,0);
  assert.equal(e.reloads.length,1);assert.equal(e.reloads[0].savedConsent,'deny');
  assert.equal(e.reloads[0].disabled,true);assert.equal(e.reloads[0].lastConsent.ad_storage,'denied');
  e.window.localStorage.setItem('nickrae_analytics_consent_v1','allow');
  e.window.dispatchEvent({type:'storage',key:'nickrae_analytics_consent_v1'});
  f.complete();f.addSuccess();e.observers[0].fn();
  assert.equal(e.window[`ga-disable-${TEST_GA4_ID}`],false);
  assert.equal(e.events().filter(x=>x.name==='ppl_form_accepted').length,0);
  assert.equal(e.allEvents().filter(x=>x.name==='page_view').length,1);
});
test('Reset revokes consent and clears measurement before reload, invalidating pending acceptance', () => {
  const e=environment(),f=signupFixture();e.window.testAPI.measurePplSignup(f.signup,0);
  e.window.NickRaePrivacy.allow();f.submit();
  let reloadCalls=0;
  e.window.location.reload=()=>{
    reloadCalls+=1;
    assert.equal(e.window.NickRaePrivacy.consent(),null);
    assert.equal(e.window[`ga-disable-${TEST_GA4_ID}`],true);
    assert.equal(e.scripts.length,0);
    assert(e.cookieWrites.some(v=>v.startsWith('_ga=;')));
    const consent=e.commands('consent').at(-1);
    assert.equal(consent[1],'update');
    for(const key of ['ad_storage','analytics_storage','ad_user_data','ad_personalization']) {
      assert.equal(consent[2][key],'denied');
    }
    assert.equal(e.window.NickRaeMeasurement.track('flight_hour_calculator_use'),false);
  };
  e.window.NickRaePrivacy.reset();assert.equal(reloadCalls,1);
  // Simulate a delayed navigation: an old Kit callback must not become valid
  // if permission is granted again before the browser replaces the document.
  e.window.NickRaePrivacy.allow();f.complete();f.addSuccess();e.observers[0].fn();
  assert.equal(e.events().filter(x=>x.name==='ppl_form_accepted').length,0);
});
test('Fresh denial does not reload, and the actual replacement-page init loads no measurement', () => {
  const fresh=environment();fresh.window.NickRaePrivacy.deny();
  assert.equal(fresh.reloads.length,0);assert.equal(fresh.createdScripts.length,0);
  const previous=environment();previous.window.NickRaePrivacy.allow();previous.window.NickRaePrivacy.deny();
  const replacement=environment({initialConsent:previous.reloads[0].savedConsent});
  replacement.document.dispatchEvent({type:'DOMContentLoaded'});
  replacement.click('https://www.amazon.com/dp/B0GN81JP9R');
  assert.equal(replacement.createdScripts.length,0);assert.equal(replacement.allEvents().length,0);
  assert.equal(replacement.reloads.length,0);assert.equal(replacement.window.NickRaePrivacy.consent(),'deny');
  replacement.window.NickRaePrivacy.allow();
  assert.equal(replacement.createdScripts.length,1);assert.equal(replacement.allEvents().length,1);
});
test('Cross-tab removal or storage clear shuts down a loaded tag and reloads once', () => {
  for(const key of ['nickrae_analytics_consent_v1',null]) {
    const e=environment();e.window.NickRaePrivacy.allow();
    e.window.localStorage.removeItem('nickrae_analytics_consent_v1');
    e.window.dispatchEvent({type:'storage',key});
    assert.equal(e.reloads.length,1);assert.equal(e.reloads[0].savedConsent,null);
    assert.equal(e.reloads[0].disabled,true);assert.equal(e.reloads[0].scriptCount,0);
    e.window.dispatchEvent({type:'storage',key});assert.equal(e.reloads.length,1);
  }
});
test('Failed or silently ignored deny/reset writes keep this page off and never reload into saved allow', () => {
  for(const action of ['deny','reset']) for(const failure of ['throw','ignore']) {
    const e=environment(),f=signupFixture();e.window.testAPI.measurePplSignup(f.signup,0);
    e.window.NickRaePrivacy.allow();f.submit();
    const eventsBefore=e.allEvents().length;
    const method=action==='deny'?'setItem':'removeItem';
    const original=e.window.localStorage[method];
    e.window.localStorage[method]=()=>{if(failure==='throw')throw Error('Storage unavailable');};
    e.window.NickRaePrivacy[action]();
    assert.equal(e.window.localStorage.getItem('nickrae_analytics_consent_v1'),'allow');
    assert.equal(e.window.NickRaePrivacy.consent(),action==='deny'?'deny':null);
    assert.equal(e.window[`ga-disable-${TEST_GA4_ID}`],true);assert.equal(e.scripts.length,0);
    assert.equal(e.reloads.length,0);assert(e.cookieWrites.length>0);
    // An old storage notification or late load callback cannot restore consent.
    e.window.dispatchEvent({type:'storage',key:'nickrae_analytics_consent_v1'});e.finishLoading();
    assert.equal(e.window.NickRaeMeasurement.track('flight_hour_calculator_use'),false);
    assert.equal(e.window[`ga-disable-${TEST_GA4_ID}`],true);
    assert.equal(e.allEvents().length,eventsBefore);assert.equal(e.reloads.length,0);
    e.window.localStorage[method]=original;e.window.NickRaePrivacy.allow();
    f.complete();f.addSuccess();e.observers[0].fn();
    assert.equal(e.events().filter(x=>x.name==='ppl_form_accepted').length,0);
  }
});
test('Withdrawal during loading reloads safely and a late load cannot configure either destination', () => {
  const e=environment({autoLoad:false});e.window.NickRaePrivacy.allow();e.window.NickRaePrivacy.deny();
  assert.equal(e.reloads.length,1);assert.equal(e.reloads[0].savedConsent,'deny');
  e.finishLoading();assert.equal(e.commands('config').length,0);assert.equal(e.allEvents().length,0);
  assert.equal(e.window[`ga-disable-${TEST_GA4_ID}`],true);
});
test('Shared helper fixes destination and URLs and excludes unknown input/identity parameters', () => {
  const e=environment();e.window.NickRaePrivacy.allow();
  e.window.NickRaeMeasurement.track('flight_hour_calculator_use', {
    event_category:'site_tool',product:'flight_hour_calculator',placement:'cheapest-flight-hours',
    link_url:'https://example.com/path?email=secret@example.com#token',
    page_location:'https://example.com/?private-token',send_to:'AW-WRONG',
    email:'secret@example.com',user_id:'secret',calculator_input:393.1,
    event_callback:()=>{throw Error('Public callback must be ignored');},event_timeout:9000
  },()=>{throw Error('Public third argument must be ignored');});
  const event=e.events()[0];assert.equal(event.params.send_to,TEST_GA4_ID);
  assert.equal(event.params.link_url,'https://example.com/path');
  assert.equal(event.params.page_location,'https://nickrae.net/aviation-workbooks/private-pilot/');
  assert(!JSON.stringify(event).includes('secret'));assert(!('calculator_input' in event.params));
  assert(!('event_callback' in event.params));assert(!('event_timeout' in event.params));
});
test('Multi-engine demo opens and sample downloads share the site consent and QA rules', () => {
  const root = path.resolve(__dirname, '..');
  const sideslip = fs.readFileSync(path.join(root, 'assets/zero-sideslip.js'), 'utf8');
  const critical = fs.readFileSync(path.join(root, 'assets/critical-engine.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'aviation-workbooks/multi-engine/index.html'), 'utf8');
  const sideslipCall = sideslip.match(/window\.NickRaeMeasurement\?\.track\('zero_sideslip_model_open',\s*\{[^}]+\}\)/);
  const criticalCall = critical.match(/window\.NickRaeMeasurement\?\.track\('critical_engine_model_open',\s*\{[^}]+\}\)/);
  const sample = (html.match(/<a\b[^>]+>/g) || []).find(tag => tag.includes('data-placement="zero-sideslip-demo"'));
  assert.ok(sideslipCall && criticalCall, 'Both models use the consent-aware helper');
  assert.ok(sample?.includes('href="/assets/workbook-previews/multi-engine-sample.pdf"'));
  assert.ok(sample.includes('data-product="multi_engine_workbook"'));
  assert.ok(!sample.includes('data-event='), 'The sample uses the existing download classifier');

  const e = environment({search:'?analytics_test=1'});
  const diagnostics = () => e.diagnostics.filter(x=>x.name!=='page_view');
  e.window.location.pathname = '/aviation-workbooks/multi-engine/';
  e.window.testAPI.attachGlobalTracking();
  const openBoth = () => {
    vm.runInNewContext(sideslipCall[0], {window:e.window});
    vm.runInNewContext(criticalCall[0], {window:e.window});
  };
  const click = () => e.click('https://nickrae.net/assets/workbook-previews/multi-engine-sample.pdf',
    {product:'multi_engine_workbook',placement:'zero-sideslip-demo'}, 'Download the sample', {attributes:{download:''}});
  openBoth();
  click();
  assert.equal(diagnostics().length, 0);
  e.window.NickRaePrivacy.allow();
  assert.equal(diagnostics().length, 0, 'Consent does not replay earlier interactions');
  openBoth();
  assert.equal(click().preventCalls, 0);
  assert.deepEqual(diagnostics().map(event => event.name), ['zero_sideslip_model_open', 'critical_engine_model_open', 'workbook_sample_download']);
  for (const event of diagnostics()) {
    assert.equal(event.params.send_to, undefined);
    assert.equal(event.params.test_traffic, 'yes');
    assert.equal(event.params.product, 'multi_engine_workbook');
    assert.equal(event.params.placement, event.name === 'critical_engine_model_open' ? 'critical-engine-demo' : 'zero-sideslip-demo');
  }
  e.window.NickRaePrivacy.deny();
  openBoth();
  click();
  assert.equal(diagnostics().length, 3);
  assertLocalOnly(e);
});

test('Actual calculator callback uses shared consent guard and sends no entered values', () => {
  const html=fs.readFileSync(path.resolve(path.dirname(site),'../blog/blog-cheapest-flight-hours.html'),'utf8');
  assert(!html.includes("gtag('event', 'flight_hour_calculator_use'"));
  const call=html.match(/window\.NickRaeMeasurement\.track\('flight_hour_calculator_use', \{[\s\S]*?\}\);/);
  assert(call,'Calculator must use the shared helper');
  const e=environment();const run=()=>vm.runInNewContext(call[0],{window:e.window});
  run();assert.equal(e.events().length,0);
  e.window.NickRaePrivacy.allow();run();assert.equal(e.events().length,1);
  assert.equal(e.events()[0].params.product,'flight_hour_calculator');
  assert.equal(e.events()[0].params.send_to,TEST_GA4_ID);
  assert(!JSON.stringify(e.events()).includes('393.1'));
  e.window.NickRaePrivacy.deny();run();assert.equal(e.events().length,1);
});

console.log(JSON.stringify({passed: tests.length, tests, source: site, scope: 'Node VM DOM doubles with an isolated test Measurement ID; no real Google or Kit network traffic. The test ID is never written to website source.'},null,2));
