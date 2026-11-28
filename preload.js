const { ipcRenderer, contextBridge } = require('electron');

// 1. Forward Main World alert & log events into Electron Main process
window.addEventListener('message', (event) => {
  if (!event.data || typeof event.data !== 'object') return;

  if (event.data.type === '__GRIDFOG_DESKTOP_ALERT__') {
    const payload = event.data.payload || {};
    ipcRenderer.send('incoming-notification', {
      title: payload.title || 'Customer',
      body: payload.body || 'New message received',
      icon: payload.icon || null,
      source: payload.source || 'reverb',
      isTeammate: !!payload.isTeammate,
      isAssigned: !!payload.isAssigned,
      isBotChat: !!payload.isBotChat,
      brandName: payload.brandName || '',
      chatInfo: payload.chatInfo || null
    });
  }

  if (event.data.type === '__GRIDFOG_LOG__') {
    ipcRenderer.send('page-log', event.data.message);
  }
});

// 2. Forward Main process actions into Page Main World
ipcRenderer.on('open-selected-chat', (event, chatInfo) => {
  window.postMessage(
    {
      type: '__GRIDFOG_OPEN_CHAT__',
      chatInfo: chatInfo || null
    },
    '*'
  );
});

ipcRenderer.on('trigger-logout', () => {
  window.postMessage({ type: '__GRIDFOG_FORCE_LOGOUT__' }, '*');
});

// 3. Expose clean test bridge
contextBridge.exposeInMainWorld('desktopApp', {
  sendTestNotification: () => {
    ipcRenderer.send('incoming-notification', {
      title: 'Gridfog Desktop Test',
      body: 'Desktop notifications and sound alerts are functioning!',
      brandName: 'Gridfog',
      isTest: true
    });
  }
});

// 4. Main World Realtime Engine for Gridfog (Laravel Sanctum + Pusher/Reverb)
const injectionCode = `
(function() {
  if (window.__GRIDFOG_DESKTOP_HOOK__) return;
  window.__GRIDFOG_DESKTOP_HOOK__ = true;

  console.log('[Gridfog Desktop] Initializing Realtime Notification Engine v1.0...');

  // ------------------------------------------------------------
  // AUTHENTICATED OPERATOR STATE & METADATA CACHE
  // ------------------------------------------------------------
  const authState = {
    authenticated: false,
    agentId: '',
    email: '',
    name: ''
  };

  const agentsById = new Map();        // agentId -> { id, name, email, photoUrl }
  const brandsByKey = new Map();       // recordId or slug -> { id, slug, name }
  const registeredBrandNames = new Set();
  const conversationsById = new Map(); // convId -> { id, brandId, customerId, status, handler, ownerId, customerName }
  const customersById = new Map();     // custId -> { id, name, email, brandId }

  const sentClientMsgIds = new Map();  // clientMessageId -> timestamp
  const sentBodyCache = new Map();     // trimmedBody -> timestamp
  const selfActionConvIds = new Map(); // convId -> timestamp (self-claim / self-resolve suppression)
  const seenEventKeys = new Map();     // eventKey -> timestamp
  const pendingConvFetches = new Map();
  let selfIdentityPromise = null;

  const PUBLIC_AUTH_ROUTES = ['/login', '/setup', '/forgot-password', '/reset-password', '/invite'];

  function isOnPublicAuthPage() {
    try {
      const p = window.location.pathname || '';
      return PUBLIC_AUTH_ROUTES.some(function(prefix) {
        return p === prefix || p.startsWith(prefix + '/');
      });
    } catch (e) {
      return false;
    }
  }

  function pruneMap(map, maxAgeMs, maxSize) {
    if (map.size <= maxSize) return;
    const now = Date.now();
    for (const [k, ts] of map.entries()) {
      if (now - ts > maxAgeMs) map.delete(k);
    }
  }

  function registerBrandName(name) {
    if (!name || typeof name !== 'string') return;
    const clean = name.trim().toLowerCase();
    if (clean.length >= 2 && clean.length <= 60) {
      registeredBrandNames.add(clean);
      registeredBrandNames.add(clean.replace(/\\s+/g, ''));
    }
  }

  function isRegisteredBrandName(str) {
    if (!str || typeof str !== 'string') return false;
    const clean = str.trim().toLowerCase();
    const compact = clean.replace(/\\s+/g, '');
    return registeredBrandNames.has(clean) || registeredBrandNames.has(compact);
  }

  function recordSentMessage(clientMsgId, bodyText) {
    const now = Date.now();
    if (clientMsgId && typeof clientMsgId === 'string') {
      sentClientMsgIds.set(clientMsgId, now);
      pruneMap(sentClientMsgIds, 60000, 100);
    }
    if (bodyText && typeof bodyText === 'string') {
      const clean = bodyText.trim();
      if (clean.length > 0) {
        sentBodyCache.set(clean, now);
        pruneMap(sentBodyCache, 25000, 80);
      }
    }
  }

  function isRecentlySentByMe(bodyText) {
    if (!bodyText || typeof bodyText !== 'string') return false;
    const ts = sentBodyCache.get(bodyText.trim());
    return !!(ts && Date.now() - ts < 20000);
  }

  function markSelfAction(convId) {
    if (!convId) return;
    selfActionConvIds.set(String(convId), Date.now());
    pruneMap(selfActionConvIds, 15000, 50);
  }

  function isSelfActionRecent(convId) {
    const ts = selfActionConvIds.get(String(convId || ''));
    return !!(ts && Date.now() - ts < 10000);
  }

  function markEventSeen(key) {
    if (!key) return false;
    const prev = seenEventKeys.get(key);
    if (prev && Date.now() - prev < 15000) return true;
    seenEventKeys.set(key, Date.now());
    pruneMap(seenEventKeys, 60000, 300);
    return false;
  }

  function unwrapApiData(json) {
    if (!json || typeof json !== 'object') return null;
    if (json.data !== undefined) return json.data;
    return json;
  }

  function absorbAgent(a) {
    if (!a || typeof a !== 'object' || typeof a.id !== 'string') return;
    agentsById.set(a.id, {
      id: a.id,
      name: a.name || a.email || 'Agent',
      email: a.email || '',
      photoUrl: a.photo_url || a.photoUrl || null
    });
    if (authState.agentId && a.id === authState.agentId) {
      authState.name = a.name || authState.name;
    }
  }

  function absorbBrand(b) {
    if (!b || typeof b !== 'object') return;
    const id = b.id ? String(b.id) : '';
    const slug = b.slug ? String(b.slug) : '';
    const entry = {
      id: id || slug,
      slug: slug || id,
      name: b.name || slug || id
    };
    if (id) brandsByKey.set(id, entry);
    if (slug) brandsByKey.set(slug, entry);
    if (b.name) registerBrandName(b.name);
    if (b.website_url) {
      try {
        registerBrandName(new URL(b.website_url).hostname);
      } catch (e) {}
    }
  }

  function absorbCustomer(c) {
    if (!c || typeof c !== 'object' || typeof c.id !== 'string') return;
    customersById.set(c.id, {
      id: c.id,
      name: c.name || c.email || 'Customer',
      email: c.email || '',
      brandId: c.brand_id || ''
    });
  }

  function absorbConversation(conv, customerObj) {
    if (!conv || typeof conv !== 'object' || typeof conv.id !== 'string') return;
    if (customerObj) absorbCustomer(customerObj);
    const custId = conv.customer_id || conv.customerId || (customerObj && customerObj.id) || '';
    const cachedCust = custId ? customersById.get(custId) : null;
    const prev = conversationsById.get(conv.id);
    conversationsById.set(conv.id, {
      id: conv.id,
      brandId: conv.brand_id || conv.brandId || (prev && prev.brandId) || '',
      customerId: custId || (prev && prev.customerId) || '',
      status: conv.status || (prev && prev.status) || 'open',
      handler: conv.handler || (prev && prev.handler) || 'human',
      ownerId: conv.owner_id !== undefined ? conv.owner_id : (conv.ownerId !== undefined ? conv.ownerId : (prev ? prev.ownerId : null)),
      customerName: (customerObj && customerObj.name) || (cachedCust && cachedCust.name) || (prev && prev.customerName) || ''
    });
  }

  function resolveBrandName(brandKey) {
    if (!brandKey) return '';
    const b = brandsByKey.get(String(brandKey));
    return (b && b.name) || '';
  }

  function resolveCustomerName(convId, custId) {
    const conv = convId ? conversationsById.get(String(convId)) : null;
    const effectiveCustId = custId || (conv && conv.customerId);
    const cust = effectiveCustId ? customersById.get(String(effectiveCustId)) : null;
    const candidate = (cust && cust.name) || (conv && conv.customerName) || '';
    if (candidate && !isRegisteredBrandName(candidate)) {
      return candidate;
    }
    return '';
  }

  // ------------------------------------------------------------
  // PASSIVE & SAFE FETCH INTERCEPTION (Sanctum API & Directory)
  // ------------------------------------------------------------
  const OrigFetch = window.fetch.bind(window);

  function extractConversationIdFromPath(pathname) {
    const prefix = '/api/conversations/';
    const idx = pathname.indexOf(prefix);
    if (idx === -1) return '';
    const rest = pathname.slice(idx + prefix.length);
    const slash = rest.indexOf('/');
    const rawId = slash === -1 ? rest : rest.slice(0, slash);
    try { return decodeURIComponent(rawId); } catch (e) { return rawId; }
  }

  function inspectApiResponse(pathname, method, status, res) {
    if (!res || typeof res.clone !== 'function') return;

    // Handle 401 unauthenticated
    if (status === 401 && pathname.startsWith('/api/')) {
      if (pathname === '/api/auth/me') {
        authState.authenticated = false;
        authState.agentId = '';
      }
      return;
    }

    if (status < 200 || status >= 300) return;

    res.clone().json().then(function(json) {
      if (!json || typeof json !== 'object') return;
      const payload = unwrapApiData(json);

      if (pathname === '/api/auth/me' || pathname === '/api/auth/login') {
        if (payload && typeof payload.id === 'string') {
          authState.authenticated = true;
          authState.agentId = payload.id;
          authState.email = payload.email || '';
          const known = agentsById.get(payload.id);
          if (known) authState.name = known.name;
        }
        return;
      }

      if (pathname === '/api/agents' && Array.isArray(payload)) {
        for (const a of payload) absorbAgent(a);
        return;
      }

      if (pathname === '/api/brands' && Array.isArray(payload)) {
        for (const b of payload) absorbBrand(b);
        return;
      }

      if (pathname === '/api/conversations' && Array.isArray(payload)) {
        for (const item of payload) {
          absorbConversation(item, item && item.customer);
        }
        return;
      }

      // Single conversation response (/api/conversations/:id, /ban, or claim/handover actions)
      if (pathname.startsWith('/api/conversations/') && payload) {
        if (payload.conversation) {
          absorbConversation(payload.conversation, payload.customer);
          return;
        }
        if (typeof payload.id === 'string' && payload.handler && payload.customer_id) {
          absorbConversation(payload, null);
          return;
        }
      }

      // Outgoing message ack from API -> ensure our own message ID is marked seen & recorded
      if (pathname.startsWith('/api/conversations/') && method === 'POST' && payload && typeof payload.id === 'string' && payload.sender_type === 'agent') {
        recordSentMessage(payload.client_message_id, payload.body);
        seenEventKeys.set('msg:' + payload.id, Date.now());
      }
    }).catch(function() {});
  }

  window.fetch = function(input, init) {
    let urlStr = '';
    let method = 'GET';
    try {
      urlStr = typeof input === 'string' ? input : (input && input.url) || '';
      method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    } catch (e) {}

    let pathname = '';
    try {
      pathname = new URL(urlStr, window.location.origin).pathname;
    } catch (e) {
      pathname = urlStr;
    }

    // Track outgoing user messages and self-actions synchronously BEFORE request completes
    try {
      if (method === 'POST' && pathname === '/api/auth/logout') {
        authState.authenticated = false;
        authState.agentId = '';
        authState.email = '';
        authState.name = '';
        conversationsById.clear();
      } else if (method !== 'GET' && pathname.startsWith('/api/conversations/')) {
        const convId = extractConversationIdFromPath(pathname);
        if (pathname.endsWith('/messages')) {
          if (init && typeof init.body === 'string') {
            const parsed = JSON.parse(init.body);
            recordSentMessage(parsed.client_message_id, parsed.body);
          }
        } else if (pathname.endsWith('/attachments')) {
          if (init && init.body && typeof init.body.get === 'function') {
            recordSentMessage(init.body.get('client_message_id'), init.body.get('caption') || '');
          }
        } else if (
          pathname.endsWith('/claim') ||
          pathname.endsWith('/takeover') ||
          pathname.endsWith('/handover') ||
          pathname.endsWith('/release') ||
          pathname.endsWith('/resolve') ||
          pathname.endsWith('/reopen')
        ) {
          markSelfAction(convId);
        }
      }
    } catch (e) {}

    return OrigFetch(input, init).then(function(res) {
      try {
        if (pathname.startsWith('/api/')) {
          inspectApiResponse(pathname, method, res.status, res);
        }
      } catch (e) {}
      return res;
    });
  };

  function ensureSelfIdentity() {
    if (authState.agentId && agentsById.size > 0) {
      return Promise.resolve();
    }
    if (selfIdentityPromise) return selfIdentityPromise;

    selfIdentityPromise = Promise.all([
      authState.agentId
        ? Promise.resolve()
        : OrigFetch('/api/auth/me', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
            .then(function(r) { return r.ok ? r.json() : null; })
            .then(function(json) {
              const d = unwrapApiData(json);
              if (d && typeof d.id === 'string') {
                authState.authenticated = true;
                authState.agentId = d.id;
                authState.email = d.email || '';
              }
            })
            .catch(function() {}),
      agentsById.size > 0
        ? Promise.resolve()
        : OrigFetch('/api/agents', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
            .then(function(r) { return r.ok ? r.json() : null; })
            .then(function(json) {
              const arr = unwrapApiData(json);
              if (Array.isArray(arr)) {
                for (const a of arr) absorbAgent(a);
              }
            })
            .catch(function() {}),
      brandsByKey.size > 0
        ? Promise.resolve()
        : OrigFetch('/api/brands', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
            .then(function(r) { return r.ok ? r.json() : null; })
            .then(function(json) {
              const arr = unwrapApiData(json);
              if (Array.isArray(arr)) {
                for (const b of arr) absorbBrand(b);
              }
            })
            .catch(function() {})
    ]).finally(function() {
      selfIdentityPromise = null;
    });

    return selfIdentityPromise;
  }

  function hydrateConversation(convId) {
    if (!convId) return Promise.resolve(null);
    const existingConv = conversationsById.get(convId);
    const existingName = resolveCustomerName(convId);
    if (existingConv && existingName) {
      return Promise.resolve(existingConv);
    }

    if (pendingConvFetches.has(convId)) {
      return pendingConvFetches.get(convId);
    }

    const fetchPromise = Promise.race([
      OrigFetch('/api/conversations/' + encodeURIComponent(convId), {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' }
      })
        .then(function(r) { return r.ok ? r.json() : null; })
        .then(function(json) {
          const d = unwrapApiData(json);
          if (d && d.conversation) {
            absorbConversation(d.conversation, d.customer);
          }
          return conversationsById.get(convId) || null;
        })
        .catch(function() { return conversationsById.get(convId) || null; }),
      new Promise(function(resolve) {
        setTimeout(function() { resolve(conversationsById.get(convId) || null); }, 1500);
      })
    ]).finally(function() {
      pendingConvFetches.delete(convId);
    });

    pendingConvFetches.set(convId, fetchPromise);
    return fetchPromise;
  }

  // Warm up identity cache if user is already logged in via persistent session
  setTimeout(function() {
    if (!isOnPublicAuthPage()) {
      ensureSelfIdentity();
    }
  }, 800);

  // ------------------------------------------------------------
  // NOTIFICATION DISPATCHER
  // ------------------------------------------------------------
  let lastNotifTime = 0;
  let lastNotifKey = '';

  function formatAttachmentBody(msg) {
    const att = msg.attachment;
    const caption = msg.body ? String(msg.body).trim() : '';
    if (!att) return caption || 'Sent an attachment';
    const prefix = att.kind === 'image' ? '📷 ' : '📄 ';
    const label = att.name || (att.kind === 'pdf' ? 'PDF document' : 'Image');
    return caption ? (prefix + caption + ' (' + label + ')') : (prefix + label);
  }

  function cleanMessageBody(rawBody) {
    return String(rawBody || '')
      .replace(/<[^>]*>?/gm, '')
      .replace(/\\s+/g, ' ')
      .trim()
      .slice(0, 500);
  }

  function notifyDesktop(opts) {
    if (isOnPublicAuthPage() && !authState.authenticated) {
      return;
    }

    const title = String(opts.title || 'Customer').trim() || 'Customer';
    const body = String(opts.body || 'New message received').trim() || 'New message received';
    const dedupeKey = title + '::' + body;
    const now = Date.now();

    if (now - lastNotifTime < 1500 && lastNotifKey === dedupeKey) {
      return;
    }
    lastNotifTime = now;
    lastNotifKey = dedupeKey;

    console.log('[Gridfog Desktop] Alert (' + (opts.source || 'Reverb') + '):', title, '->', body);

    window.postMessage(
      {
        type: '__GRIDFOG_DESKTOP_ALERT__',
        payload: {
          title: title,
          body: body,
          icon: opts.icon || null,
          source: opts.source || 'Reverb',
          isTeammate: !!opts.isTeammate,
          isAssigned: !!opts.isAssigned,
          isBotChat: !!opts.isBotChat,
          brandName: opts.brandName || '',
          chatInfo: opts.chatInfo || null
        }
      },
      '*'
    );
  }

  // ------------------------------------------------------------
  // CLICK-TO-OPEN CONVERSATION HANDLER
  // ------------------------------------------------------------
  function getVueRouter() {
    try {
      const appEl = document.getElementById('app');
      return appEl && appEl.__vue_app__ && appEl.__vue_app__.config && appEl.__vue_app__.config.globalProperties && appEl.__vue_app__.config.globalProperties.$router;
    } catch (e) {
      return null;
    }
  }

  function findConversationLinkInDOM(convId, customerName, bodySnippet) {
    if (convId) {
      const exact = document.querySelector(
        'a[href$="/inbox/' + convId + '"], a[href*="/inbox/' + convId + '"]'
      );
      if (exact) return exact;
    }

    const rows = Array.from(document.querySelectorAll('a[href*="/inbox/"]'));
    if (customerName && customerName.toLowerCase() !== 'customer') {
      const lowerName = customerName.toLowerCase().trim();
      const byName = rows.find(function(r) {
        return r.textContent.toLowerCase().includes(lowerName);
      });
      if (byName) return byName;
    }

    if (bodySnippet && bodySnippet.length > 5) {
      const lowerSnippet = bodySnippet.toLowerCase().trim();
      const byBody = rows.find(function(r) {
        return r.textContent.toLowerCase().includes(lowerSnippet);
      });
      if (byBody) return byBody;
    }

    return null;
  }

  function selectChatInPage(chatInfo) {
    if (!chatInfo) return false;
    const convId = chatInfo.conversationId || '';
    const customerName = chatInfo.customerName || '';
    const bodySnippet = chatInfo.bodySnippet || '';

    console.log('[Gridfog Desktop] Click-to-open:', convId || customerName);

    // Strategy 1: Native Vue Router direct navigation (works from any view and any tab!)
    const router = getVueRouter();
    if (convId && router && typeof router.push === 'function') {
      try {
        router.push({ name: 'inbox', params: { conversationId: convId } }).catch(function() {});
        return true;
      } catch (e) {}
    }

    // Strategy 2: Visible DOM link match
    let link = findConversationLinkInDOM(convId, customerName, bodySnippet);
    if (link) {
      link.scrollIntoView({ block: 'nearest' });
      link.click();
      return true;
    }

    // Strategy 3: Switch between Inbox filter tabs (All / Unassigned / AI / Closed) to locate link
    const tabs = Array.from(document.querySelectorAll('[role="tablist"] button[role="tab"]'));
    for (const tab of tabs) {
      if (tab.getAttribute('aria-selected') !== 'true') {
        tab.click();
        link = findConversationLinkInDOM(convId, customerName, bodySnippet);
        if (link) {
          link.scrollIntoView({ block: 'nearest' });
          link.click();
          return true;
        }
      }
    }

    // Strategy 4: HTML5 History + popstate fallback
    if (convId) {
      try {
        window.history.pushState({}, '', '/inbox/' + encodeURIComponent(convId));
        window.dispatchEvent(new PopStateEvent('popstate'));
        return true;
      } catch (e) {}
    }

    // Strategy 5: Click Inbox nav button or first unread row
    const unreadBadge = document.querySelector('a[href*="/inbox/"] [aria-label*="unread"]');
    if (unreadBadge) {
      const row = unreadBadge.closest('a[href*="/inbox/"]');
      if (row) {
        row.click();
        return true;
      }
    }

    return false;
  }

  window.addEventListener('message', function(event) {
    if (!event.data || typeof event.data !== 'object') return;
    if (event.data.type === '__GRIDFOG_OPEN_CHAT__') {
      selectChatInPage(event.data.chatInfo);
    } else if (event.data.type === '__GRIDFOG_FORCE_LOGOUT__') {
      OrigFetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(function() {});
    }
  });

  // ------------------------------------------------------------
  // LARAVEL REVERB / PUSHER WEBSOCKET FRAME HANDLERS
  // ------------------------------------------------------------
  async function handleMessageCreated(payload) {
    const msg = payload && payload.message;
    if (!msg || typeof msg.id !== 'string' || typeof msg.conversation_id !== 'string') return;

    if (markEventSeen('msg:' + msg.id)) return;

    // Ignore internal system logs
    if (msg.sender_type === 'system' || msg.kind === 'event') return;

    // Wait for operator ID before filtering agent replies
    await ensureSelfIdentity();

    if (msg.sender_type === 'agent') {
      // Strictly suppress our own outgoing messages & notes
      if (authState.agentId && msg.agent_id && msg.agent_id === authState.agentId) {
        console.log('[Gridfog Desktop] Suppressing own reply (agent_id match)');
        return;
      }
      if (msg.client_message_id && sentClientMsgIds.has(msg.client_message_id)) {
        console.log('[Gridfog Desktop] Suppressing own reply (client_message_id match)');
        return;
      }
      if (msg.body && isRecentlySentByMe(msg.body)) {
        console.log('[Gridfog Desktop] Suppressing own reply (recent text match)');
        return;
      }
    }

    // Do not alert on AI's own outgoing auto-reply echoes; customer messages inside AI chats DO alert
    if (msg.sender_type === 'bot') {
      return;
    }

    const conv = await hydrateConversation(msg.conversation_id);
    const brandName = resolveBrandName((conv && conv.brandId) || payload.brand_id);
    const customerName = resolveCustomerName(msg.conversation_id) || 'Customer';

    const rawBody = msg.kind === 'attachment' ? formatAttachmentBody(msg) : msg.body;
    const bodyText = cleanMessageBody(rawBody) || 'Sent a new message';

    const chatInfo = {
      conversationId: String(msg.conversation_id),
      customerName: customerName,
      bodySnippet: bodyText.slice(0, 45)
    };

    if (msg.sender_type === 'agent') {
      const teammate = msg.agent_id ? agentsById.get(msg.agent_id) : null;
      const teammateName = (teammate && teammate.name) || 'Teammate';
      const titlePrefix = msg.kind === 'note' ? '📝 Note by ' : '👥 ';
      notifyDesktop({
        title: titlePrefix + teammateName + ' (' + customerName + ')',
        body: bodyText,
        icon: (teammate && teammate.photoUrl) || null,
        source: msg.kind === 'note' ? 'TeammateNote' : 'TeammateReply',
        isTeammate: true,
        isAssigned: false,
        isBotChat: false,
        brandName: brandName,
        chatInfo: chatInfo
      });
      return;
    }

    // Incoming customer message (queue, assigned, OR bot-driven chat)
    const isBotChat = !!(conv && conv.handler === 'bot');
    notifyDesktop({
      title: customerName,
      body: bodyText,
      icon: null,
      source: isBotChat ? 'BotChatCustomer' : 'CustomerMessage',
      isTeammate: false,
      isAssigned: false,
      isBotChat: isBotChat,
      brandName: brandName,
      chatInfo: chatInfo
    });
  }

  async function handleConversationUpdated(payload) {
    const conv = payload && payload.conversation;
    if (!conv || typeof conv.id !== 'string') return;

    const prev = conversationsById.get(conv.id) ? Object.assign({}, conversationsById.get(conv.id)) : null;
    absorbConversation(conv, null);

    if (conv.status !== 'open') return;

    const prevOwnerId = prev ? prev.ownerId : null;
    const newOwnerId = conv.owner_id !== undefined ? conv.owner_id : null;
    const ownerChanged = !!(newOwnerId && newOwnerId !== prevOwnerId);
    const botHandedOver = !!(prev && prev.handler === 'bot' && conv.handler === 'human' && !newOwnerId);

    if (!ownerChanged && !botHandedOver) return;

    await ensureSelfIdentity();
    await hydrateConversation(conv.id);

    const customerName = resolveCustomerName(conv.id, conv.customer_id) || 'Customer';
    const brandName = resolveBrandName(conv.brand_id || payload.brand_id);
    const chatInfo = {
      conversationId: String(conv.id),
      customerName: customerName,
      bodySnippet: ''
    };

    if (ownerChanged) {
      if (markEventSeen('assign:' + conv.id + ':' + String(conv.owner_version || newOwnerId))) return;

      // Avoid popup when the current operator just clicked Claim themselves
      if (authState.agentId && newOwnerId === authState.agentId && isSelfActionRecent(conv.id)) {
        return;
      }

      const assignee = agentsById.get(newOwnerId);
      const assigneeName = (assignee && assignee.name) || 'an agent';
      notifyDesktop({
        title: '📌 Assigned: ' + customerName,
        body: 'Chat assigned to ' + assigneeName,
        icon: (assignee && assignee.photoUrl) || null,
        source: 'ChatAssigned',
        isTeammate: false,
        isAssigned: true,
        isBotChat: false,
        brandName: brandName,
        chatInfo: chatInfo
      });
      return;
    }

    if (botHandedOver) {
      if (markEventSeen('handover:' + conv.id + ':' + String(conv.owner_version || 0))) return;
      notifyDesktop({
        title: '🙋 Needs Human: ' + customerName,
        body: 'AI handed over this conversation to the human queue',
        icon: null,
        source: 'AIHandover',
        isTeammate: false,
        isAssigned: true,
        isBotChat: false,
        brandName: brandName,
        chatInfo: chatInfo
      });
    }
  }

  function processWebSocketFrame(raw) {
    if (!raw || typeof raw !== 'string') return;
    const trimmed = raw.trim();
    if (!trimmed.startsWith('{')) return;

    let frame = null;
    try {
      frame = JSON.parse(trimmed);
    } catch (e) {
      return;
    }
    if (!frame || typeof frame !== 'object') return;

    const evtName = String(frame.event || '').replace(/^\\./, '').toLowerCase();
    if (!evtName || evtName.startsWith('pusher:') || evtName.startsWith('pusher_internal:')) {
      return;
    }

    let payload = frame.data;
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload);
      } catch (e) {
        return;
      }
    }
    if (!payload || typeof payload !== 'object') return;

    if (evtName === 'message.created') {
      handleMessageCreated(payload);
    } else if (evtName === 'conversation.updated') {
      handleConversationUpdated(payload);
    }
  }

  // Wrap window.WebSocket non-intrusively via addEventListener('message')
  const OrigWebSocket = window.WebSocket;
  window.WebSocket = function() {
    const ws = new (Function.prototype.bind.apply(OrigWebSocket, [null].concat(Array.prototype.slice.call(arguments))))();
    ws.addEventListener('message', function(event) {
      try {
        if (event && typeof event.data === 'string') {
          processWebSocketFrame(event.data);
        }
      } catch (err) {}
    });
    return ws;
  };
  window.WebSocket.prototype = OrigWebSocket.prototype;
  window.WebSocket.CONNECTING = OrigWebSocket.CONNECTING;
  window.WebSocket.OPEN = OrigWebSocket.OPEN;
  window.WebSocket.CLOSING = OrigWebSocket.CLOSING;
  window.WebSocket.CLOSED = OrigWebSocket.CLOSED;

  // ------------------------------------------------------------
  // HTML5 NOTIFICATION PERMISSION SHIM & DEDUPLICATION
  // ------------------------------------------------------------
  class CustomNotification extends EventTarget {
    constructor(title, options = {}) {
      super();
      this.title = title || 'Gridfog';
      this.body = options.body || '';
      this.icon = options.icon || '';
      this.tag = options.tag || '';
      this.data = options.data || null;

      if (Date.now() - lastNotifTime > 3000 && !isRecentlySentByMe(this.body)) {
        notifyDesktop({
          title: this.title,
          body: this.body,
          icon: this.icon,
          source: 'HTML5Notification',
          chatInfo: {
            customerName: this.title,
            bodySnippet: this.body
          }
        });
      }

      setTimeout(() => {
        const showEvt = new Event('show');
        this.dispatchEvent(showEvt);
        if (typeof this.onshow === 'function') this.onshow(showEvt);
      }, 10);
    }
    close() {
      const closeEvt = new Event('close');
      this.dispatchEvent(closeEvt);
      if (typeof this.onclose === 'function') this.onclose(closeEvt);
    }
    static get permission() { return 'granted'; }
    static requestPermission(cb) {
      const p = Promise.resolve('granted');
      if (typeof cb === 'function') p.then(cb);
      return p;
    }
  }

  try {
    window.Notification = CustomNotification;
  } catch (e) {}

  if (navigator.permissions && navigator.permissions.query) {
    const origQuery = navigator.permissions.query.bind(navigator.permissions);
    navigator.permissions.query = function(param) {
      if (param && param.name === 'notifications') {
        return Promise.resolve({
          state: 'granted',
          onchange: null,
          addEventListener: function() {},
          removeEventListener: function() {},
          dispatchEvent: function() { return false; }
        });
      }
      return origQuery(param);
    };
  }

  console.log('[Gridfog Desktop] Realtime Notification Engine Active!');
})();
`;

function injectMainWorldEngine() {
  const target = document.head || document.documentElement;
  if (target) {
    const script = document.createElement('script');
    script.textContent = injectionCode;
    target.prepend(script);
    script.remove();
  }
}

if (document.head || document.documentElement) {
  injectMainWorldEngine();
} else {
  document.addEventListener('DOMContentLoaded', injectMainWorldEngine);
}
