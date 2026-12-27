(() => {
  'use strict';

  const TAG_ID = 'AW-18126210838';
  // Set only after the production web stream and its Measurement ID are verified.
  const GA4_ID = 'G-VLXK9FKZ0R';
  const ga4Configured = typeof GA4_ID === 'string' && /^G-[A-Z0-9]+$/.test(GA4_ID);
  const CONSENT_KEY = 'nickrae_analytics_consent_v1';
  const OUTBOUND_WAIT_MS = 250;
  // Verified against Kit's generated HTML, not inferred from field labels.
  const PPL_MATCHING_CONFIG = Object.freeze({
    enabled: true,
    mapping_sha256: 'bd9605de8c62fcd406ec0e7f8c703e086553d50545f1bba35da11c06a5fb1189',
    fields: Object.freeze({
      gclid: {api_key:'nr_ads_gclid', input_name:'fields[nr_ads_gclid]'},
      receipt: {api_key:'nr_ads_receipt', input_name:'fields[nr_ads_receipt]'},
      submitted_at: {api_key:'nr_ads_submitted_at', input_name:'fields[nr_ads_submitted_at]'},
      campaign: {api_key:'nr_ads_campaign', input_name:'fields[nr_ads_campaign]'}
    })
  });
  const MATCHING_REVOKE_KEY = 'nickrae_ppl_measurement_withdrawal_v1';
  const matchingAssetVersion = 'a6234c7a4fc4';
  let confirmedSignupClient;
  let matchingExplicitAllowPending = false;
  // Suppress measurement for the whole test tab, even before a consent choice.
  // Only this bit persists. Never append it to a link, form or shared URL.
  const productionHost = window.location.protocol === 'https:'
    && ['nickrae.net', 'www.nickrae.net'].includes(window.location.hostname);
  const TEST_KEY = 'nickrae_analytics_test_v1';
  function testSession() {
    if (!productionHost) return false;
    try { return window.sessionStorage.getItem(TEST_KEY) === '1'; }
    catch (_) { return true; } // Cannot rule out a test visit. Keep Google off.
  }
  const markers = new URLSearchParams(window.location.search).getAll('analytics_test');
  const startTest = productionHost && markers.length === 1 && markers[0] === '1';
  if (startTest) {
    try { window.sessionStorage.setItem(TEST_KEY, '1'); } catch (_) {}
  }
  const testTraffic = startTest || testSession();

  // Some browsers allow reads but drop writes when storage is full. In that
  // state even a clean URL could be the second page of an unrecorded test.
  // Probe only after consent, leaving no marker on ordinary visits.
  function canStartGoogle() {
    try {
      const tab = window.sessionStorage;
      if (tab.getItem(TEST_KEY) === '1') return false;
      tab.setItem(TEST_KEY, '0');
      const writable = tab.getItem(TEST_KEY) === '0';
      tab.removeItem(TEST_KEY);
      return writable;
    } catch (_) { return false; }
  }

  // Only campaign values we publish are eligible for forwarding or Google
  // measurement. Never turn arbitrary URL text into subscriber/analytics data.
  const PPL_CAMPAIGNS = new Map([
    ['youtube', {medium: 'video', content: new Set([
      'laxHqAqtRIg', 'mZdwer_KGV0', 'Uuo15pRmiQI',
      'vaPO0eD5SIo', 'k5icun6orDQ', '1QZxKtL2uz0', 'channel_profile'
    ])}],
    ['x', {medium: 'social', content: new Set(['flight_funded_article'])}],
    ['google', {medium: 'cpc', content: new Set(['ppl_search_v1']), requiresConsent: true}]
  ]);
  // Exact owner-exported Amazon Attribution destinations, verified 2026-11-04.
  // Measurement campaign 580958396931951268: owned nickrae.net book buttons.
  // These identify aggregate Amazon outcomes, never a browser purchase event.
  const PPL_AMAZON_DESTINATIONS = Object.freeze({
    ppl_workbook: Object.freeze({
      raw: 'https://www.amazon.com/dp/B0GN81JP9R',
      attributed: 'https://www.amazon.com/dp/B0GN81JP9R?maas=maas_adg_DBA815843312363D5D3F45083F4C4E79_afap_abs&ref_=aa_maas&tag=maas'
    }),
    ppl_workbook_kindle: Object.freeze({
      raw: 'https://www.amazon.com/dp/B0GN3LCV4F',
      attributed: 'https://www.amazon.com/dp/B0GN3LCV4F?maas=maas_adg_19FC51D8CF41E7D8A86DAE468A4AF5C2_afap_abs&ref_=aa_maas&tag=maas'
    })
  });
  const pplAmazonOriginals = new WeakMap();
  const pplGoogleLinkOriginals = new WeakMap();
  const pplGoogleCustomLinks = new WeakSet();
  let analyticsReady = false;
  let analyticsInitialized = false;
  let analyticsConfigured = false;
  let analyticsLoaded = false;
  let analyticsScript;
  let pageViewSent = false;
  let consentResizeObserver;
  let consentResizeHandler;
  let consentRevision = 0;
  let consentOverride;
  let withdrawalReloadRequested = false;
  if (ga4Configured) window[`ga-disable-${GA4_ID}`] = true;
  const WORKBOOK_PRODUCTS = {
    'private-pilot': 'ppl_workbook',
    'instrument-rating': 'instrument_workbook',
    'commercial-pilot': 'commercial_workbook',
    'multi-engine': 'multi_engine_workbook',
    'vfr-radio': 'vfr_radio_calls_workbook'
  };

  function currentConsent() {
    // A failed storage write must never undo a withdrawal on this page.
    if (consentOverride !== undefined) return consentOverride;
    try { return window.localStorage.getItem(CONSENT_KEY); }
    catch (_) { return null; }
  }

  function globalPrivacyControl() {
    return window.navigator?.globalPrivacyControl === true;
  }

  function trafficLabels() {
    return testTraffic
      ? {test_traffic: 'yes', traffic_type: 'internal', debug_mode: true}
      : {test_traffic: 'no'};
  }

  function setConsent(value) {
    if (value !== currentConsent()) consentRevision += 1;
    consentOverride = value === 'allow' ? undefined : value;
    try {
      if (value === null) window.localStorage.removeItem(CONSENT_KEY);
      else window.localStorage.setItem(CONSENT_KEY, value);
    }
    catch (_) {}
  }

  function matchingStatus(state) {
    const messages = {
      'withdrawal-pending': 'Measurement is off on this page. Your withdrawal is still being saved and will retry when the connection returns.',
      'withdrawal-saved': 'These measurement receipts can no longer authorize new imports.'
    };
    let status = document.getElementById('ppl-matching-choice-status');
    if (!messages[state]) { status?.remove(); return; }
    if (!status) {
      status = document.createElement('p');
      status.id = 'ppl-matching-choice-status';
      status.setAttribute('role', 'status');
      status.setAttribute('aria-live', 'polite');
      status.setAttribute('aria-atomic', 'true');
      const choice = document.querySelector('[aria-labelledby="privacy-choice-title"]');
      (choice || document.querySelector('footer') || document.body).appendChild(status);
    }
    status.textContent = messages[state];
  }

  function matchingChoice(value, explicit = false) {
    if (value !== 'allow' || globalPrivacyControl()) {
      matchingExplicitAllowPending = false;
      // Persist this non-identifying marker synchronously, even if the optional
      // first-party receipt library has not loaded before a privacy reload.
      try {
        if (explicit || globalPrivacyControl() || window.localStorage.getItem(CONSENT_KEY) !== 'allow') {
          window.localStorage.setItem(MATCHING_REVOKE_KEY, '1');
        }
      } catch (_) {}
      if (!confirmedSignupClient) {
        try {
          if (JSON.parse(window.localStorage.getItem('nickrae_ppl_measurement_receipts_v1') || '{}').receipts?.length) {
            matchingStatus('withdrawal-pending');
          }
        } catch (_) {}
      }
    } else if (explicit && !confirmedSignupClient) matchingExplicitAllowPending = true;
    confirmedSignupClient?.choice(value, explicit);
  }

  function matchingLinkPresent() {
    if (testTraffic || !PPL_MATCHING_CONFIG.enabled || window.location.protocol !== 'https:'
      || window.location.hostname !== 'nickrae.net' || window.location.port
      || !/^\/aviation-workbooks\/private-pilot\/(?:index\.html)?$/.test(window.location.pathname)) return false;
    const query = new URLSearchParams(window.location.search);
    const exact = {utm_source:'google', utm_medium:'cpc', utm_campaign:'free_ppl_cards', utm_content:'ppl_search_v1'};
    return !query.has('analytics_test') && query.getAll('gclid').length === 1
      && /^[A-Za-z0-9._~-]{10,512}$/.test(query.get('gclid') || '')
      && Object.entries(exact).every(([key, value]) => query.getAll(key).length === 1 && query.get(key) === value);
  }

  function loadConfirmedSignupMatching() {
    if (window.location.protocol !== 'https:' || window.location.hostname !== 'nickrae.net'
      || window.location.port || typeof window.fetch !== 'function') return;
    const script = document.createElement('script');
    script.async = true;
    script.referrerPolicy = 'no-referrer';
    script.src = `/assets/confirmed-signup.js?v=${matchingAssetVersion}`;
    script.onload = () => {
      if (confirmedSignupClient || !window.NickRaeConfirmedSignup?.create) return;
      confirmedSignupClient = window.NickRaeConfirmedSignup.create({
        // Keep receipt withdrawals available, but never grant or attach a test click.
        config: testTraffic ? {...PPL_MATCHING_CONFIG, enabled: false} : PPL_MATCHING_CONFIG,
        currentConsent, globalPrivacyControl,
        onStatus: matchingStatus,
        onChoiceNeeded: () => { if (!matchingExplicitAllowPending) showBanner(true); }
      });
      confirmedSignupClient.start();
      if (matchingExplicitAllowPending && currentConsent() === 'allow' && !globalPrivacyControl()) {
        matchingExplicitAllowPending = false;
        confirmedSignupClient.choice('allow', true);
      }
    };
    // A blocked library leaves signup usable and adds no optional form fields.
    document.head.appendChild(script);
  }

  // Never include query strings, fragments, mail addresses or input values in
  // our measurement payloads. Retailer navigation is handled separately below.
  function measurementUrl(value) {
    try {
      const url = new URL(value, window.location.href);
      return /^https?:$/.test(url.protocol) ? url.origin + url.pathname : '';
    } catch (_) { return ''; }
  }

  function pplCampaign() {
    const query = new URLSearchParams(window.location.search);
    const single = (key) => query.getAll(key).length === 1 ? query.get(key) : null;
    const source = single('utm_source');
    const medium = single('utm_medium');
    const campaign = single('utm_campaign');
    const content = single('utm_content');
    const approved = PPL_CAMPAIGNS.get(source);
    if (!approved || medium !== approved.medium || campaign !== 'free_ppl_cards'
      || !approved.content.has(content)) return {};
    // The owned Search campaign is optional measurement. Do not retain its
    // labels on links or add them to native submissions before permission.
    if (approved.requiresConsent && (currentConsent() !== 'allow' || globalPrivacyControl())) return {};
    return {utm_source: source, utm_medium: medium, utm_campaign: campaign, utm_content: content};
  }

  function googleCampaign() {
    let campaign = pplCampaign();
    // This one published newsletter link has a fixed, non-personal campaign.
    // Keep it separate from PPL forwarding and native form attribution.
    if (!campaign.utm_source && window.location.pathname === '/blog/faa-medguide-pilot-medication-guide.html') {
      const approved = {
        utm_source: 'pilot_ai_tools', utm_medium: 'email',
        utm_campaign: 'faa_medguide_20261022', utm_content: 'companion_article'
      };
      const query = new URLSearchParams(window.location.search);
      if (Object.entries(approved).every(([key, value]) => query.getAll(key).length === 1 && query.get(key) === value)) {
        campaign = approved;
      }
    }
    if (!campaign.utm_source) return {};
    return {
      campaign_source: campaign.utm_source,
      campaign_medium: campaign.utm_medium,
      campaign_name: campaign.utm_campaign,
      campaign_content: campaign.utm_content
    };
  }

  function preservePplAttribution() {
    const campaign = pplCampaign();
    const links = document.querySelectorAll('a[href]');
    links.forEach((link) => {
      const original = pplGoogleLinkOriginals.get(link);
      if (!original) return;
      if (link.href !== original.forwarded) {
        // Preserve a downstream feature's deliberate change to our link.
        pplGoogleCustomLinks.add(link);
        pplGoogleLinkOriginals.delete(link);
      } else if (campaign.utm_source !== 'google') {
        link.href = original.href;
        pplGoogleLinkOriginals.delete(link);
      }
    });
    if (!campaign.utm_source) return;
    links.forEach((link) => {
      if (pplGoogleCustomLinks.has(link) || pplGoogleLinkOriginals.has(link)) return;
      const href = link.getAttribute('href');
      // Native fragment navigation already keeps this page's URL intact.
      if (!href || href.startsWith('#') || link.hasAttribute('download')) return;
      try {
        const url = new URL(href, window.location.href);
        const localPage = url.origin === window.location.origin && /^https?:$/.test(url.protocol)
          && (url.pathname.endsWith('/') || url.pathname.endsWith('.html'));
        const hostedForm = url.origin === 'https://nick-rae.kit.com'
          && url.pathname.replace(/\/$/, '') === '/899d974875';
        if (!localPage && !hostedForm) return;
        // A deliberately tagged destination keeps its own campaign. Avoid
        // mixing fields from two campaigns or rewriting outbound retailers.
        if ([...url.searchParams.keys()].some((key) => key.startsWith('utm_'))) return;
        Object.entries(campaign).forEach(([key, value]) => url.searchParams.set(key, value));
        if (campaign.utm_source === 'google') {
          pplGoogleLinkOriginals.set(link, {href: link.href, forwarded: url.toString()});
        }
        link.href = url.toString();
      } catch (_) {}
    });
  }

  function canAttributePplAmazon() {
    if (!productionHost || testTraffic
      || window.location.port
      || !/^\/aviation-workbooks\/private-pilot\/(?:index\.html)?$/.test(window.location.pathname)
      || new URLSearchParams(window.location.search).has('analytics_test')) return false;
    // pplCampaign validates the entire exact tuple and its consent/GPC gate.
    return pplCampaign().utm_source === 'google';
  }

  function refreshPplAmazonLink(link) {
    try {
      const original = pplAmazonOriginals.get(link);
      if (original && link.href !== original.raw && link.href !== original.attributed) {
        // Another feature deliberately changed this URL. Preserve its choice.
        pplAmazonOriginals.delete(link);
        return link.href;
      }
      if (!link?.matches?.('a[href]')
        || !['private-pilot-hero', 'private-pilot-formats'].includes(link.dataset.placement)
        || !Object.hasOwn(PPL_AMAZON_DESTINATIONS, link.dataset.product)) {
        if (original) { link.href = original.raw; pplAmazonOriginals.delete(link); }
        return link?.href;
      }
      const destination = PPL_AMAZON_DESTINATIONS[link.dataset.product];
      if (original && original.raw !== destination.raw) {
        link.href = original.raw;
        pplAmazonOriginals.delete(link);
        return link.href;
      }
      if (!original) {
        // Never take ownership of pretagged, other-book or custom destinations.
        if (link.href !== destination.raw) return link.href;
        pplAmazonOriginals.set(link, destination);
      }
      link.href = canAttributePplAmazon() ? destination.attributed : destination.raw;
      return link.href;
    } catch (_) { return link?.href; }
  }

  function refreshPplAmazonLinks() {
    document.querySelectorAll('a[href]').forEach(refreshPplAmazonLink);
  }

  function refreshOptionalAttribution() {
    preservePplAttribution();
    refreshPplAmazonLinks();
    if (globalPrivacyControl()) matchingChoice('deny');
  }

  function attachPplAmazonAttribution() {
    // Recheck the live choice before native/new-tab/menu navigation as well as
    // ordinary clicks. No gesture is prevented or replaced by this listener.
    const refreshGesture = (event) => {
      preservePplAttribution();
      const link = event.target.closest?.('a[href]');
      if (link) refreshPplAmazonLink(link);
    };
    ['pointerdown', 'keydown', 'click', 'auxclick', 'contextmenu', 'focusin'].forEach((name) => {
      document.addEventListener(name, refreshGesture, true);
    });
    window.addEventListener('focus', refreshOptionalAttribution);
    window.addEventListener('pageshow', refreshOptionalAttribution);
    document.addEventListener('visibilitychange', refreshOptionalAttribution);
    refreshOptionalAttribution();
  }

  function attachPplNativeAttribution() {
    const approvedForm = (event) => {
      try {
        const form = event.target;
        if (!form?.matches?.('form[data-uid="899d974875"][data-sv-form="10042240"]')) return null;
        const action = new URL(form.action, window.location.href);
        if (form.method.toLowerCase() !== 'post' || action.origin !== 'https://app.kit.com'
          || action.pathname !== '/forms/10042240/subscriptions') return null;
        return form;
      } catch (_) { return null; }
    };
    document.addEventListener('submit', (event) => {
      const form = approvedForm(event);
      if (!form) return;
      try {
        // Remove our fields from any previously canceled native attempt before
        // target handlers can construct FormData. Leave vendor fields intact.
        form.querySelectorAll('input[data-nickrae-native-attribution]').forEach((input) => input.remove());
      } catch (_) {}
    }, true);
    document.addEventListener('submit', (event) => {
      const form = approvedForm(event);
      // Kit's target handler prevents default. Only enhance the ordinary POST.
      if (!form || event.defaultPrevented) return;
      try {
        const campaign = new URLSearchParams(pplCampaign()).toString();
        const values = {
          host: measurementUrl(window.location.href) + (campaign ? `?${campaign}` : ''),
          search: campaign ? `?${campaign}` : '',
          referrer: document.referrer ? measurementUrl(document.referrer) : ''
        };
        Object.entries(values).forEach(([name, value]) => {
          const existing = [...form.querySelectorAll(`input[name="${name}"]`)];
          // A future Kit embed may supply its own fields; leave those intact.
          if (existing.some((input) => !input.dataset.nickraeNativeAttribution)) return;
          const input = existing[0] || document.createElement('input');
          input.type = 'hidden';
          input.name = name;
          input.value = value;
          input.dataset.nickraeNativeAttribution = name;
          existing.slice(1).forEach((duplicate) => duplicate.remove());
          if (!existing.length) form.appendChild(input);
        });
      } catch (_) {
        // Attribution must never stop a visitor from subscribing.
      }
    });
  }

  function canMeasure() {
    return ga4Configured && analyticsReady && !globalPrivacyControl()
      && currentConsent() === 'allow' && (testTraffic || typeof window.gtag === 'function');
  }

  function trackEvent(name, parameters = {}, onProcessed) {
    if (!canMeasure()) return false;
    const details = {};
    ['event_category', 'product', 'placement', 'form_id', 'destination_host'].forEach((key) => {
      if (typeof parameters[key] === 'string') details[key] = parameters[key];
    });
    if (parameters.link_url) details.link_url = measurementUrl(parameters.link_url);
    if (typeof onProcessed === 'function') {
      details.event_callback = onProcessed;
      details.event_timeout = OUTBOUND_WAIT_MS;
    }
    const params = {
      ...details,
      page_path: window.location.pathname,
      page_location: measurementUrl(window.location.href),
      page_referrer: document.referrer ? measurementUrl(document.referrer) : '',
      measurement_version: '2026-10-14',
      ...trafficLabels()
    };
    if (testTraffic) {
      window.dispatchEvent(new CustomEvent('nickrae:test-event', {detail: {name, params}}));
    } else {
      window.gtag('event', name, {...params, send_to: GA4_ID});
    }
    return true;
  }

  function measurementReady() {
    analyticsReady = true;
    if (!pageViewSent) pageViewSent = trackEvent('page_view');
    window.dispatchEvent(new CustomEvent('nickrae:analytics-ready'));
  }

  function activateMeasurement() {
    if (testTraffic || !analyticsLoaded || analyticsReady || globalPrivacyControl() || currentConsent() !== 'allow') return;
    window.gtag('consent', 'update', {
      ad_storage: 'granted',
      analytics_storage: 'granted',
      ad_user_data: 'granted',
      ad_personalization: 'denied'
    });
    if (ga4Configured) window[`ga-disable-${GA4_ID}`] = false;
    if (!analyticsConfigured) {
      analyticsConfigured = true;
      // A connected Ads destination may already share the GA4 tag. Disable all
      // automatic config pageviews, then emit exactly one explicitly to GA4.
      const config = {
        send_page_view: false,
        allow_google_signals: false,
        allow_ad_personalization_signals: false,
        page_location: measurementUrl(window.location.href),
        page_referrer: document.referrer ? measurementUrl(document.referrer) : '',
        ...trafficLabels(),
        // Google documents these campaign overrides. They preserve our known
        // campaign attribution while page_location continues to omit queries.
        ...googleCampaign()
      };
      // Set before either config so automatic GA4 session/first-visit events
      // inherit the same classification as our explicit pageview and events.
      window.gtag('set', config);
      window.gtag('config', TAG_ID, config);
      if (ga4Configured) window.gtag('config', GA4_ID, config);
    }
    measurementReady();
  }

  function loadAnalytics() {
    if (!productionHost || globalPrivacyControl() || analyticsReady || currentConsent() !== 'allow') return;
    // Run the same event classifiers without creating a Google queue, loading
    // either tag or clearing the GA opt-out. Diagnostics stay on the page.
    if (testTraffic) {
      if (ga4Configured) measurementReady();
      return;
    }
    if (!canStartGoogle()) return;
    window.dataLayer = window.dataLayer || [];
    window.gtag = function gtag(){ window.dataLayer.push(arguments); };
    if (!analyticsInitialized) {
      analyticsInitialized = true;
      // Recheck permission on load before configuring either destination. A
      // withdrawal during the request must not leave a queued granted config.
      window.gtag('consent', 'default', {
        ad_storage: 'denied',
        analytics_storage: 'denied',
        ad_user_data: 'denied',
        ad_personalization: 'denied'
      });
      window.gtag('js', new Date());
    }

    if (!analyticsScript) {
      analyticsScript = document.createElement('script');
      analyticsScript.async = true;
      analyticsScript.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(TAG_ID)}`;
      analyticsScript.onload = () => {
        analyticsLoaded = true;
        activateMeasurement();
      };
      analyticsScript.onerror = () => {
        analyticsScript?.remove();
        analyticsScript = null;
        analyticsLoaded = false;
        analyticsReady = false;
      };
    }
    // Reuse the same already-started script after withdrawal. Re-creating it
    // could initialize automatic listeners twice or replay dataLayer history.
    if (!analyticsScript.isConnected) document.head.appendChild(analyticsScript);
    activateMeasurement();
  }

  function clearGoogleCookies() {
    const names = ['_ga', '_gid', '_gat', '_gcl_au'];
    try {
      document.cookie.split(';').forEach((part) => {
        const name = part.split('=')[0].trim();
        if (name.startsWith('_ga') || name.startsWith('_gcl')) names.push(name);
      });
      [...new Set(names)].forEach((name) => {
        ['', `; domain=${window.location.hostname}`, '; domain=.nickrae.net'].forEach((domain) => {
          document.cookie = `${name}=; Max-Age=0; path=/; SameSite=Lax${domain}`;
        });
      });
    } catch (_) {}
  }

  function disableAnalytics() {
    if (ga4Configured) window[`ga-disable-${GA4_ID}`] = true;
    const wasLoaded = analyticsInitialized;
    if (wasLoaded && typeof window.gtag === 'function') {
      try {
        window.gtag('consent', 'update', {
          ad_storage: 'denied',
          analytics_storage: 'denied',
          ad_user_data: 'denied',
          ad_personalization: 'denied'
        });
      } catch (_) {}
    }
    analyticsReady = false;
    document.querySelectorAll('script[src*="googletagmanager.com/gtag/js"]').forEach((script) => script.remove());
    clearGoogleCookies();
    if (wasLoaded) window.gtag = function gtagDisabled() {};
    else {
      try { delete window.gtag; } catch (_) {}
      try { delete window.dataLayer; } catch (_) {}
    }
  }

  function reloadWithoutMeasurement(force = false) {
    if (withdrawalReloadRequested || (!force && !analyticsInitialized)) return;
    try {
      // Read durable storage, not the page override: never reload into an old
      // saved allowance if the browser rejected the withdrawal/reset write.
      if (window.localStorage.getItem(CONSENT_KEY) === 'allow') return;
    } catch (_) { return; }
    withdrawalReloadRequested = true;
    window.location.reload();
  }

  function workbookProduct(url) {
    if (url.origin !== window.location.origin) return undefined;
    const match = url.pathname.match(/^\/aviation-workbooks\/([^/]+)\/(?:index\.html)?$/);
    return match ? WORKBOOK_PRODUCTS[match[1]] : undefined;
  }

  function eventNameFor(link, url) {
    if (!/^https?:$/.test(url.protocol)) return null;
    if (workbookProduct(url) && !url.hash) return 'product_detail_click';
    if (link.dataset.event === 'product_view') return 'product_detail_click';
    if (link.dataset.event === 'workbook_sample_view') return 'workbook_preview_click';
    if (link.dataset.event) return link.dataset.event;
    if (link.dataset.track) return `openclaw_${link.dataset.track}_click`;
    const host = url.hostname.replace(/^www\./, '');
    if (host === 'amazon.com' || host.endsWith('.amazon.com') || host === 'a.co') return 'amazon_click';
    if (host === 'gumroad.com' || host.endsWith('.gumroad.com')) return 'gumroad_click';
    if (host === 'apps.apple.com') return 'app_store_click';
    if (host === 'nick-rae.kit.com' && url.pathname.replace(/\/$/, '') === '/899d974875') return 'ppl_signup_fallback_click';
    if (url.origin !== window.location.origin) return 'outbound_cta_click';
    if (url.pathname.startsWith('/assets/workbooks/previews/') || url.pathname.startsWith('/assets/workbook-previews/')) {
      return url.pathname.endsWith('.pdf') ? 'workbook_sample_download' : 'workbook_preview_open';
    }
    if (url.pathname.startsWith('/assets/workbooks/') && url.pathname.endsWith('.pdf')) return 'workbook_sample_download';
    if (['#preview', '#instrument-sample'].includes(url.hash)) return 'workbook_preview_click';
    if (url.hash === '#free-ppl-cards') return 'ppl_signup_click';
    if (link.dataset.product) return 'site_cta_click';
    return null;
  }

  function attachGlobalTracking() {
    document.addEventListener('click', (event) => {
      const link = event.target.closest && event.target.closest('a[href],button[data-event]');
      if (!link) return;
      try {
        preservePplAttribution();
        const ownedGoogleLink = pplGoogleLinkOriginals.has(link);
        refreshPplAmazonLink(link);
        const ownedAmazonLink = pplAmazonOriginals.has(link);
        const url = link.href ? new URL(link.href, window.location.href) : new URL(window.location.href);
        const eventName = eventNameFor(link, url);
        if (!eventName) return;
        const parameters = {
          event_category: link.dataset.category || 'site_cta',
          product: workbookProduct(url) || link.dataset.product || workbookProduct(new URL(window.location.href)),
          placement: link.dataset.placement || document.body.dataset.page || window.location.pathname,
          link_url: link.href ? measurementUrl(link.href) : undefined,
          destination_host: url.hostname
        };
        const target = (link.getAttribute('target') || document.querySelector('base[target]')?.getAttribute('target') || '').toLowerCase();
        const waitForOutbound = !testTraffic && canMeasure() && link.matches('a[href]') && url.origin !== window.location.origin
          && event.cancelable && !event.defaultPrevented && event.button === 0
          && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
          && (!target || target === '_self') && !link.onclick
          && !['download', 'onclick', 'referrerpolicy', 'ping', 'attributionsrc'].some((attribute) => link.hasAttribute(attribute))
          && !/(^|\s)noreferrer(\s|$)/i.test(link.getAttribute('rel') || '');
        if (!waitForOutbound) {
          trackEvent(eventName, parameters);
          return;
        }
        // Give the event a brief processing window before this document leaves.
        // The timer also releases navigation if a blocker suppresses callbacks.
        event.preventDefault();
        let navigated = false;
        const navigate = () => {
          if (navigated) return;
          navigated = true;
          window.clearTimeout(timer);
          // Permission or GPC may change during the short processing window.
          // Resolve from the immutable raw book URL again at actual navigation.
          preservePplAttribution();
          const destination = ownedAmazonLink ? refreshPplAmazonLink(link)
            : ownedGoogleLink ? link.href : url.href;
          window.location.assign(destination || url.href);
        };
        const timer = window.setTimeout(navigate, OUTBOUND_WAIT_MS);
        try {
          if (!trackEvent(eventName, parameters, navigate)) navigate();
        } catch (_) { navigate(); }
      } catch (_) {}
    });
  }

  function addPrivacyLink() {
    const footer = document.querySelector('footer');
    if (!footer || footer.querySelector('a[href$="/privacy/"],a[href$="/privacy"]')) return;
    const separator = document.createTextNode(' · ');
    const link = document.createElement('a');
    link.href = '/privacy/';
    link.textContent = 'Privacy';
    footer.append(separator, link);
  }

  function removeBanner() {
    consentResizeObserver?.disconnect();
    if (consentResizeHandler) {
      window.removeEventListener('resize', consentResizeHandler);
      window.visualViewport?.removeEventListener('resize', consentResizeHandler);
      consentResizeHandler = null;
    }
    document.getElementById('privacy-consent')?.remove();
    document.getElementById('privacy-consent-spacer')?.remove();
    document.documentElement.style.removeProperty('--privacy-banner-space');
  }

  function showBanner(matchingChoiceNeeded = false) {
    if ((currentConsent() && !matchingChoiceNeeded) || document.getElementById('privacy-consent')) return;
    const banner = document.createElement('section');
    banner.id = 'privacy-consent';
    banner.setAttribute('role', 'dialog');
    banner.setAttribute('aria-label', 'Analytics choice');
    const copy = document.createElement('div');
    copy.className = 'privacy-consent-copy';
    const message = document.createElement('span');
    message.id = 'privacy-consent-description';
    message.textContent = matchingChoiceNeeded || matchingLinkPresent()
      ? 'Optional Google, Kit and Amazon measurement can link this visit to an email-confirmed signup. Google does not receive your email.'
      : 'Google and Amazon analytics and ad measurement are off by default.';
    banner.setAttribute('aria-describedby', message.id);
    const details = document.createElement('a');
    details.href = '/privacy/';
    details.textContent = 'Privacy details';
    copy.append(message, details);

    const actions = document.createElement('div');
    actions.className = 'privacy-consent-actions';
    const deny = document.createElement('button');
    deny.type = 'button';
    deny.dataset.consent = 'deny';
    deny.textContent = 'Necessary only';
    const allow = document.createElement('button');
    allow.type = 'button';
    allow.className = 'allow';
    allow.dataset.consent = 'allow';
    allow.textContent = 'Allow measurement';
    actions.append(deny, allow);
    banner.append(copy, actions);
    const style = document.createElement('style');
    style.id = 'privacy-consent-style';
    style.textContent = `
      #privacy-consent{position:fixed;z-index:2147483647;left:calc(1rem + env(safe-area-inset-left,0px));right:calc(1rem + env(safe-area-inset-right,0px));bottom:calc(1rem + env(safe-area-inset-bottom,0px));max-width:920px;max-height:calc(100vh - 2rem - env(safe-area-inset-top,0px) - env(safe-area-inset-bottom,0px));max-height:calc(100dvh - 2rem - env(safe-area-inset-top,0px) - env(safe-area-inset-bottom,0px));overflow-y:auto;overscroll-behavior:contain;margin:auto;display:flex;align-items:center;justify-content:space-between;gap:.65rem;padding:.65rem .8rem;background:#10222c;color:#f2efe9;border:1px solid #4a5e68;border-radius:5px;box-shadow:0 10px 25px #0d15262b;font:400 14px/1.45 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}
      .privacy-consent-copy span{color:#dbeafe}.privacy-consent-copy a{margin-inline-start:.4em;white-space:nowrap;color:#f7d7a5;text-decoration:underline;text-underline-offset:2px}
      .privacy-consent-actions{display:flex;gap:.6rem;flex:none}.privacy-consent-actions button{min-height:44px;border:1px solid #90a0a8;border-radius:3px;padding:.55rem .85rem;background:transparent;color:#fffaed;font:500 14px/1 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;cursor:pointer}.privacy-consent-actions button:hover{background:#203b49}.privacy-consent-actions button:focus-visible,.privacy-consent-copy a:focus-visible{outline:3px solid #fbbf24;outline-offset:3px}
      html{scroll-padding-bottom:var(--privacy-banner-space,0px)}
      @media(max-width:700px){#privacy-consent{align-items:stretch;flex-direction:column;gap:.5rem;padding:.55rem .65rem;left:calc(.5rem + env(safe-area-inset-left,0px));right:calc(.5rem + env(safe-area-inset-right,0px));bottom:calc(.5rem + env(safe-area-inset-bottom,0px));max-height:min(40dvh,calc(100dvh - 1rem - env(safe-area-inset-top,0px) - env(safe-area-inset-bottom,0px)))}.privacy-consent-actions{display:grid;grid-template-columns:1fr 1fr}.privacy-consent-actions button{width:100%;padding-inline:.25rem}}
    `;
    banner.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-consent]');
      if (!button) return;
      if (button.dataset.consent === 'allow') window.NickRaePrivacy.allow();
      else window.NickRaePrivacy.deny();
    });
    if (!document.getElementById(style.id)) document.head.appendChild(style);
    document.body.appendChild(banner);
    // Reserve actual overlay height so bottom-of-page content remains reachable
    // without accepting tracking. Keep the allowance correct on zoom/rotation.
    const spacer = document.createElement('div');
    spacer.id = 'privacy-consent-spacer';
    spacer.setAttribute('aria-hidden', 'true');
    document.body.appendChild(spacer);
    const reserveSpace = () => {
      const bottom = parseFloat(window.getComputedStyle(banner).bottom) || 0;
      const space = `${Math.ceil(banner.getBoundingClientRect().height + bottom) + 16}px`; // actual bottom inset plus focus-outline clearance
      spacer.style.height = space;
      document.documentElement.style.setProperty('--privacy-banner-space', space);
    };
    consentResizeHandler = reserveSpace;
    window.addEventListener('resize', reserveSpace, {passive: true});
    window.visualViewport?.addEventListener('resize', reserveSpace, {passive: true});
    reserveSpace();
    if (typeof ResizeObserver === 'function') {
      consentResizeObserver = new ResizeObserver(reserveSpace);
      consentResizeObserver.observe(banner);
    }
  }

  function enhanceNavigation() {
    document.querySelectorAll('body > nav.site-header').forEach((nav, index) => {
      const original = nav.querySelector('.menu-toggle');
      const links = nav.querySelector('.links, .nav-links');
      if (!original || !links) return;
      // Until the disclosure is ready, the ordinary hash link opens the same list.
      const button = document.createElement('button');
      button.className = 'menu-toggle';
      button.textContent = original.textContent;
      button.type = 'button';
      button.setAttribute('aria-label', 'Navigation menu');
      if (!links.id) links.id = `site-navigation-${index}`;
      button.setAttribute('aria-controls', links.id);
      const setOpen = (open) => {
        links.classList.toggle('open', open);
        button.setAttribute('aria-expanded', String(open));
      };
      setOpen(window.location.hash === `#${links.id}`);
      button.addEventListener('click', () => {
        setOpen(button.getAttribute('aria-expanded') !== 'true');
        // WebKit does not focus buttons on pointer activation. Keep Escape and Tab in the menu.
        button.focus({preventScroll: true});
      });
      links.addEventListener('click', (event) => {
        if (event.target.closest('a')) setOpen(false);
      });
      nav.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && button.getAttribute('aria-expanded') === 'true') {
          setOpen(false);
          button.focus();
        }
      });
      const mobile = window.matchMedia('(max-width:860px)');
      mobile.addEventListener('change', () => setOpen(false));
      original.replaceWith(button);
      nav.classList.add('navigation-enhanced');
    });
  }

  function enhanceArticleTables() {
    if (!document.body.classList.contains('article-page')) return;
    document.querySelectorAll('main table').forEach((table, index) => {
      // Existing accessible scroll regions already provide their own names/hints.
      if (table.closest('[role="region"][tabindex], .article-table-scroll')) return;
      const existing = table.parentElement;
      const reuse = existing?.matches('.summary-table, .table-wrap, .table-scroll');
      const region = reuse ? existing : document.createElement('div');
      if (!reuse) {
        table.before(region);
        region.appendChild(table);
      }
      region.classList.add('article-table-scroll');
      region.tabIndex = 0;
      region.setAttribute('role', 'region');
      const headings = [...document.querySelectorAll('main h2, main h3')];
      const heading = headings.filter((item) => item.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).pop();
      const label = table.caption?.textContent.trim() || heading?.textContent.trim() || `Article comparison ${index + 1}`;
      if (!region.hasAttribute('aria-label') && !region.hasAttribute('aria-labelledby')) {
        region.setAttribute('aria-label', `${label} table`);
      }
      const hint = document.createElement('p');
      hint.className = 'article-table-hint';
      hint.id = `article-table-hint-${index + 1}`;
      hint.textContent = 'Scroll sideways to read the full table. Keyboard: focus the table, then use the arrow keys.';
      region.after(hint);
      const describedBy = region.getAttribute('aria-describedby');
      region.setAttribute('aria-describedby', [describedBy, hint.id].filter(Boolean).join(' '));
      const updateHint = () => { hint.hidden = region.scrollWidth <= region.clientWidth + 1; };
      updateHint();
      if (typeof ResizeObserver === 'function') {
        const observer = new ResizeObserver(updateHint);
        observer.observe(region);
        observer.observe(table);
      } else window.addEventListener('resize', updateHint, {passive: true});
    });
  }

  function measurePplSignup(signup, index) {
    const uid = '899d974875';
    const formSelector = `form[data-uid="${uid}"]`;
    const successSelector = `.formkit-alert-success[data-element="success"][id="${uid}"]`;
    const parameters = {
      event_category: 'ppl_signup',
      form_id: uid,
      product: 'free_ppl_cards',
      placement: `${window.location.pathname}:ppl-${index + 1}`
    };
    let form;
    let viewed = false;
    let accepted = false;
    let pendingRevision = null;
    let completionSeen = false;
    let previousSuccess = new Set(signup.querySelectorAll(successSelector));

    const visible = (element) => {
      if (!element || !element.isConnected || element.hidden || !element.getClientRects().length) return false;
      const style = window.getComputedStyle(element);
      return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
    };
    const recordView = () => {
      if (viewed || !visible(form)) return;
      const rect = form.getBoundingClientRect();
      const width = Math.max(0, Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0));
      const height = Math.max(0, Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0));
      // One measured impression per rendered placement, at least 25% visible.
      if (width * height >= rect.width * rect.height * 0.25 && rect.width * rect.height > 0) {
        viewed = trackEvent('ppl_form_view', parameters);
      }
    };
    const visibilityObserver = typeof IntersectionObserver === 'function'
      ? new IntersectionObserver(recordView, {threshold: [0, 0.25]}) : null;

    signup.addEventListener('submit', (event) => {
      if (!event.target.matches(formSelector)) return;
      recordView();
      completionSeen = false;
      previousSuccess = new Set(signup.querySelectorAll(successSelector));
      pendingRevision = trackEvent('ppl_form_submit', parameters) ? consentRevision : null;
    }, true);
    const recordAcceptance = () => {
      // Kit accepted the form submission. Email confirmation is measured separately.
      accepted = trackEvent('ppl_form_accepted', parameters);
      pendingRevision = null;
    };
    // Kit emits this before showing the accepted message or following its redirect.
    // Its detail contains the entered email, so leave it unread.
    signup.addEventListener('ckjs:submission:complete', (event) => {
      if (!event.target.matches(formSelector) || accepted || pendingRevision !== consentRevision) return;
      completionSeen = true;
      let afterSubscribe;
      try {
        afterSubscribe = JSON.parse(event.target.getAttribute('data-options') || '{}').settings?.after_subscribe;
      } catch {
        return;
      }
      if (afterSubscribe?.action === 'redirect'
        && afterSubscribe.redirect_url === 'https://nickrae.net/assets/free-ppl-oral-scenario-cards.pdf') {
        recordAcceptance();
      }
    });

    const inspect = () => {
      const currentForm = signup.querySelector(formSelector);
      if (currentForm !== form) {
        if (form) visibilityObserver?.unobserve(form);
        form = currentForm;
        if (form) visibilityObserver?.observe(form);
      }
      recordView();
      if (accepted || !completionSeen || pendingRevision === null || pendingRevision !== consentRevision) return;
      const success = signup.querySelector(successSelector);
      if (!previousSuccess.has(success) && visible(success)) {
        recordAcceptance();
      }
    };
    const observer = new MutationObserver(inspect);
    observer.observe(signup, {childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden']});
    window.addEventListener('nickrae:analytics-ready', inspect);
    if (!visibilityObserver) {
      window.addEventListener('scroll', recordView, {passive: true});
      window.addEventListener('resize', recordView, {passive: true});
    }
    inspect();
  }

  // Keep provider validation intact. Translate only bare network/HTTP errors
  // that otherwise leave a student staring at “TypeError” with no next step.
  function signupError(message) {
    const text = message.trim();
    if (/^(?:TypeError:\s*)?(?:Failed to fetch|Load failed|NetworkError when attempting to fetch resource\.?|Network request failed)$/i.test(text)) {
      return 'Kit didn’t confirm your request. Check your connection and try again.';
    }
    if (/^(?:Unprocessable Entity|Unprocessable Content|Bad Request)$/i.test(text)) {
      return 'Kit couldn’t accept this request. Check your email address and try again.';
    }
    return message;
  }

  function enhancePplSignup() {
    const uid = '899d974875';
    document.querySelectorAll('.ppl-signup').forEach((signup, index) => {
      measurePplSignup(signup, index);
      const enhance = () => {
        const form = signup.querySelector(`form[data-uid="${uid}"]`);
        if (form) {
          signup.dataset.kitUid = uid;
          const email = form.querySelector('input[name="email_address"]');
          if (email) {
            if (!email.id) email.id = `ppl-email-${uid}-${index + 1}`;
            email.autocomplete = 'email';
            email.spellcheck = false;
            if (![...form.querySelectorAll('label')].some((label) => label.htmlFor === email.id)) {
              const label = document.createElement('label');
              label.className = 'ppl-email-label';
              label.htmlFor = email.id;
              label.textContent = 'Email address';
              email.before(label);
            }
          }
        }
        if (signup.dataset.kitUid !== uid) return;
        signup.querySelectorAll('.formkit-alert-error, [data-element="errors"]').forEach((alert) => {
          // Kit renders its errors as a list. Keep its native list semantics;
          // aria-live announces updates without an incompatible alert role.
          if (alert.matches('ul, ol')) alert.removeAttribute('role');
          else alert.setAttribute('role', 'alert');
          alert.setAttribute('aria-live', 'assertive');
          alert.setAttribute('aria-atomic', 'true');
          for (const item of alert.querySelectorAll('li')) {
            const friendly = signupError(item.textContent);
            if (friendly !== item.textContent) item.textContent = friendly;
          }
        });
        signup.querySelectorAll('.formkit-alert-success').forEach((status) => {
          status.setAttribute('role', 'status');
          status.setAttribute('aria-live', 'polite');
          status.setAttribute('aria-atomic', 'true');
        });
      };
      enhance();
      const observer = new MutationObserver(enhance);
      observer.observe(signup, {childList: true, subtree: true, attributes: true, attributeFilter: ['class']});
    });
  }

  function init() {
    enhanceNavigation();
    // Native disclosure stays usable without JS. The root scroll padding already
    // includes the measured privacy notice, and nearest avoids moving a visible answer.
    const answer = document.getElementById('fuel-answer');
    answer?.addEventListener('toggle', () => {
      if (answer.open) answer.scrollIntoView({block: 'nearest', behavior: 'instant'});
    });
    enhanceArticleTables();
    enhancePplSignup();
    addPrivacyLink();
    preservePplAttribution();
    attachPplNativeAttribution();
    attachPplAmazonAttribution();
    attachGlobalTracking();
    loadConfirmedSignupMatching();
    if (currentConsent() === 'allow') loadAnalytics();
    else if (!currentConsent()) showBanner();
  }

  // A page cached before QA started may still have the active Google SDK.
  // Re-enter through the test-only path before accepting more interactions.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && !testTraffic && testSession()) {
      if (ga4Configured) window[`ga-disable-${GA4_ID}`] = true;
      analyticsReady = false;
      window.location.reload();
    }
  }, true);

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, {once:true});
  else init();

  window.addEventListener('storage', (event) => {
    if (event.key !== CONSENT_KEY && event.key !== null) return;
    // Another tab can revoke consent while this tab still has Google's SDK.
    consentRevision += 1;
    refreshOptionalAttribution();
    matchingChoice(currentConsent());
    if (currentConsent() === 'allow') {
      loadAnalytics();
    }
    else {
      disableAnalytics();
      reloadWithoutMeasurement();
    }
  });

  window.NickRaePrivacy = {
    consent: currentConsent,
    allow(){ setConsent('allow'); removeBanner(); refreshOptionalAttribution(); matchingChoice('allow', true); loadAnalytics(); },
    deny(){
      setConsent('deny');
      matchingChoice('deny', true);
      refreshOptionalAttribution();
      removeBanner();
      disableAnalytics();
      reloadWithoutMeasurement();
    },
    reset(){
      setConsent(null);
      matchingChoice(null, true);
      refreshOptionalAttribution();
      // Revoke active measurement before navigation can trigger unload events.
      disableAnalytics();
      reloadWithoutMeasurement(true);
    }
  };
  // Shared entry point for the calculator; it uses the same consent, host,
  // destination and URL protections as clicks and signup measurement.
  window.NickRaeMeasurement = Object.freeze({testMode: testTraffic, track: (name, parameters) => trackEvent(name, parameters)});
})();
