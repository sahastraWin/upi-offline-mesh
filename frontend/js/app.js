/* ===================================================================
 * UPI Offline Mesh — control room frontend
 *
 * Works in THREE ways, with no build step:
 *   1. http://localhost:8080          (Spring Boot serves this folder)  <- easiest
 *   2. Double-click frontend/index.html          (file://)
 *   3. VS Code / Antigravity "Live Server" (e.g. http://127.0.0.1:5500)
 * In cases 2 and 3 it talks to the backend at http://localhost:8080.
 * To point at a different backend, set window.UPI_API_BASE before this script.
 *
 * Everything on screen comes from these endpoints:
 *   GET  /api/mesh/state  /api/accounts  /api/transactions  /api/server-key
 *   POST /api/demo/send   /api/mesh/gossip  /api/mesh/flush  /api/mesh/reset
 * Hop animations are derived by diffing /api/mesh/state before and after
 * a gossip round; the backend does not report individual links.
 * =================================================================== */

'use strict';

const API_BASE = (typeof window.UPI_API_BASE === 'string')
    ? window.UPI_API_BASE
    : ((location.protocol.startsWith('http') && location.port === '8080')
        ? ''
        : 'http://localhost:8080');

/** The backend's demo endpoint injects at this device; the request below always names it. */
const SENDER_DEVICE = 'phone-alice';
const PACKET_TTL = 5;
const POLL_MS = 3000;
const BACKEND_ID = '__backend';
const MAX_FLIGHTS = 32;

const $ = id => document.getElementById(id);
const SVG_NS = 'http://www.w3.org/2000/svg';
const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 });
const sleep = ms => new Promise(r => setTimeout(r, ms));

const state = {
    online: null,          // null = not known yet, true / false after first poll
    mesh: null,            // last /api/mesh/state
    accounts: null,        // last /api/accounts
    txs: null,             // last /api/transactions
    busy: false,           // an action (and its animation) is running
    lastPacket: null,      // last /api/demo/send response + what was sent
    algorithm: null,       // from /api/server-key
    layoutKey: '',         // device ids + flags the current mesh drawing was built for
    positions: {},         // deviceId -> [x, y] centre in the mesh viewBox
    nodes: new Map(),      // deviceId -> element refs
    edges: new Map(),      // "a|b" -> <line>
    seenTx: null,          // Set of tx ids already shown (null until first load)
    flushedSinceInject: false,
    accountKey: ''
};

/* =================================================================== helpers */

async function api(path, options) {
    let res;
    try {
        res = await fetch(API_BASE + path, options);
    } catch (e) {
        throw new Error('Backend unreachable');
    }
    if (!res.ok) {
        let detail = '';
        try {
            const body = await res.json();
            detail = body.message || body.error || '';
        } catch (e) { /* not JSON */ }
        throw new Error(res.status + (detail ? ' · ' + detail : ' ' + res.statusText));
    }
    return res.json();
}

function svg(tag, attrs, parent) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) for (const k in attrs) el.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(el);
    return el;
}

function icon(name, cls) {
    return `<svg class="icon${cls ? ' ' + cls : ''}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    ));
}

const money = v => inr.format(Number(v) || 0);
const shortId = id => String(id || '').substring(0, 8);
const reduced = () => motionQuery.matches;

function timeOf(value) {
    if (!value) return '';
    const d = new Date(value);
    return isNaN(d) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
}

/* ======================================================================= log */

function log(message, kind = '', iconName = 'arrow-right') {
    const list = $('log');
    const li = document.createElement('li');
    li.className = kind ? 'log--' + kind : '';
    li.innerHTML = `<time>${esc(timeOf(Date.now()))}</time>${icon(iconName)}<span>${esc(message)}</span>`;
    list.prepend(li);
    while (list.children.length > 80) list.lastElementChild.remove();
}

/* =================================================================== status */

function setOnline(ok) {
    const prev = state.online;
    state.online = ok;
    const lamp = $('status');
    lamp.className = 'lamp ' + (ok ? 'lamp--ok' : 'lamp--down');
    $('status-text').textContent = ok ? 'Backend connected' : 'Backend offline';

    const overlay = $('mesh-overlay');
    $('overlay-loading').hidden = true;
    $('overlay-error').hidden = ok;
    overlay.classList.toggle('is-hidden', ok);
    $('mesh').classList.toggle('is-stale', !ok);
    $('mesh').classList.toggle('is-online', ok);
    document.querySelector('.rail--right').classList.toggle('is-stale', !ok && state.accounts !== null);

    if (ok && prev === false) log('Backend reconnected', 'ok', 'check');
    if (!ok && prev !== false) log('Lost contact with the backend at ' + (API_BASE || location.origin), 'bad', 'alert');
}

/* ================================================================== refresh */

async function refresh({ force = false } = {}) {
    try {
        const [m, accs, txs] = await Promise.all([
            api('/api/mesh/state'),
            api('/api/accounts'),
            api('/api/transactions')
        ]);
        // An action started while this poll was in flight: let the action own the screen.
        if (state.busy && !force) return;
        setOnline(true);
        applyMesh(m);
        applyAccounts(accs);
        applyLedger(txs);
        if (!state.algorithm) loadAlgorithm();
    } catch (err) {
        if (state.busy && !force) return;
        setOnline(false);
    }
    updateGates();
}

async function loadAlgorithm() {
    try {
        const k = await api('/api/server-key');
        state.algorithm = k.algorithm || null;
        renderInspector();
    } catch (e) { /* optional detail; inspector works without it */ }
}

/* ===================================================================== mesh */

/** Fixed order: the sender phone, then offline relays, then bridges; ties by id. */
function orderDevices(devices) {
    const rank = d => d.deviceId === SENDER_DEVICE ? 0 : (d.hasInternet ? 2 : 1);
    return [...devices].sort((a, b) => rank(a) - rank(b) || a.deviceId.localeCompare(b.deviceId));
}

const VB = { w: 1100, h: 680, boundary: 890 };
const NODE = { w: 196, h: 96 };

function computePositions(ordered) {
    const pos = {};
    const sender = ordered.find(d => d.deviceId === SENDER_DEVICE);
    const relays = ordered.filter(d => !d.hasInternet && d !== sender);
    const bridges = ordered.filter(d => d.hasInternet);

    const spread = (list, xFor) => list.forEach((d, i) => {
        const t = (i + 1) / (list.length + 1);
        pos[d.deviceId] = [xFor(t), Math.round(40 + t * 600)];
    });

    const mid = Math.round(VB.h / 2);
    if (sender) pos[sender.deviceId] = [130, mid];
    spread(relays, t => Math.round(380 + 110 * Math.sin(Math.PI * t)));
    spread(bridges, () => 755);
    pos[BACKEND_ID] = [1005, mid];
    return pos;
}

function edgeKey(a, b) { return a < b ? a + '|' + b : b + '|' + a; }

function buildMesh(ordered) {
    const pos = computePositions(ordered);
    state.positions = pos;
    state.nodes.clear();
    state.edges.clear();

    const zone = $('layer-zone'), edges = $('layer-edges'), nodes = $('layer-nodes');
    zone.replaceChildren(); edges.replaceChildren(); nodes.replaceChildren(); $('layer-packets').replaceChildren();

    // Signature: the signal boundary. Everything left of it has no internet.
    svg('rect', { x: 0, y: 0, width: VB.boundary, height: VB.h, class: 'zone-fill' }, zone);
    svg('line', { x1: VB.boundary, y1: 14, x2: VB.boundary, y2: VB.h - 14, class: 'zone-boundary' }, zone);
    svg('text', { x: 18, y: 30, class: 'zone-label' }, zone).textContent = 'NO INTERNET';
    svg('text', { x: 18, y: 50, class: 'zone-caption' }, zone).textContent = 'Phones talk over Bluetooth only';
    svg('text', { x: VB.boundary + 18, y: 30, class: 'zone-label zone-label--net' }, zone).textContent = 'INTERNET';

    // Gossip reaches every phone from every phone, so draw the full mesh.
    const phones = ordered.map(d => d.deviceId);
    for (let i = 0; i < phones.length; i++) {
        for (let j = i + 1; j < phones.length; j++) {
            const key = edgeKey(phones[i], phones[j]);
            const [a, b] = key.split('|');
            const g = edgeGeometry(pos[a], pos[b], phones.filter(p => p !== a && p !== b).map(p => pos[p]));
            const path = svg('path', { d: `M${g.x1} ${g.y1} Q${g.cx} ${g.cy} ${g.x2} ${g.y2}`, class: 'edge' }, edges);
            path.geom = g;
            state.edges.set(key, path);
        }
    }
    // Only bridges cross the boundary.
    ordered.filter(d => d.hasInternet).forEach(d => {
        const [x1, y1] = pos[d.deviceId], [x2, y2] = pos[BACKEND_ID];
        const line = svg('line', { x1: x1 + NODE.w / 2, y1, x2: x2 - 90, y2, class: 'uplink' }, edges);
        state.edges.set(edgeKey(d.deviceId, BACKEND_ID), line);
    });

    ordered.forEach(d => buildPhoneNode(d, pos[d.deviceId], nodes));
    buildBackendNode(pos[BACKEND_ID], nodes);
}

function buildPhoneNode(d, [cx, cy], parent) {
    const isSender = d.deviceId === SENDER_DEVICE;
    const g = svg('g', {
        class: 'node ' + (d.hasInternet ? 'node--bridge' : 'node--offline'),
        transform: `translate(${cx - NODE.w / 2} ${cy - NODE.h / 2})`
    }, parent);
    const title = svg('title', {}, g);

    if (d.hasInternet) {
        svg('rect', { x: -4, y: -4, width: NODE.w + 8, height: NODE.h + 8, rx: 14, class: 'bridge-wave' }, g);
    }
    svg('rect', { width: NODE.w, height: NODE.h, rx: 10, class: 'node-body' }, g);
    svg('rect', { x: -2, y: -2, width: NODE.w + 4, height: NODE.h + 4, rx: 12, class: 'node-flash' }, g);
    svg('use', { href: '#i-phone', x: 12, y: 12, width: 20, height: 20, class: 'node-icon' }, g);
    svg('use', { href: d.hasInternet ? '#i-bars' : '#i-bluetooth', x: NODE.w - 30, y: 12, width: 18, height: 18, class: 'node-badge' }, g);
    svg('text', { x: 38, y: 28, class: 'node-name' }, g).textContent = d.deviceId;

    const role = isSender ? 'Sender' : (d.hasInternet ? 'Bridge' : 'Relay');
    svg('text', { x: 12, y: 52, class: 'node-status' }, g).textContent =
        role + ' · ' + (d.hasInternet ? '4G online' : 'Bluetooth only');

    const pips = svg('g', { transform: 'translate(12 68)' }, g);
    const count = svg('text', { x: NODE.w - 12, y: 78, 'text-anchor': 'end', class: 'node-count' }, g);

    state.nodes.set(d.deviceId, { g, title, pips, count, lastIds: null });
}

function buildBackendNode([cx, cy], parent) {
    const w = 180, h = 112;
    const g = svg('g', { class: 'node node--backend', transform: `translate(${cx - w / 2} ${cy - h / 2})` }, parent);
    svg('rect', { width: w, height: h, rx: 10, class: 'node-body' }, g);
    svg('rect', { x: -2, y: -2, width: w + 4, height: h + 4, rx: 12, class: 'node-flash' }, g);
    svg('use', { href: '#i-server', x: 12, y: 12, width: 20, height: 20, class: 'node-icon' }, g);
    svg('text', { x: 38, y: 28, class: 'node-name' }, g).textContent = 'Backend';
    svg('text', { x: 12, y: 54, class: 'node-status' }, g).textContent = 'Decrypts, dedupes, settles';
    const cache = svg('text', { x: 12, y: 80, class: 'node-count' }, g);
    svg('title', {}, g).textContent = 'Spring Boot backend. The cache holds hashes of packets already processed.';

    const stamp = svg('g', { class: 'stamp', transform: `translate(0 ${h + 12})` }, g);
    svg('rect', { width: w, height: 32, rx: 16, class: 'stamp-bg' }, stamp);
    const stampIcon = svg('use', { x: 12, y: 8, width: 16, height: 16, class: 'stamp-icon' }, stamp);
    const stampText = svg('text', { x: 34, y: 21, class: 'stamp-text' }, stamp);

    state.nodes.set(BACKEND_ID, { g, cache, stamp, stampIcon, stampText });
}

function renderPhone(d) {
    const n = state.nodes.get(d.deviceId);
    if (!n) return;
    const ids = d.packetIds || [];
    const key = ids.join(',');
    if (n.lastIds === key) return;
    n.lastIds = key;

    n.g.classList.toggle('has-packets', ids.length > 0);
    n.count.textContent = ids.length === 0 ? 'empty' : ids.length + (ids.length === 1 ? ' packet' : ' packets');
    n.title.textContent = d.deviceId + (ids.length ? ' holds: ' + ids.join(', ') : ' holds no packets');

    n.pips.replaceChildren();
    const shown = Math.min(ids.length, 8);
    if (shown === 0) {
        svg('rect', { x: 0, y: 0, width: 16, height: 8, rx: 4, class: 'node-pip-empty' }, n.pips);
    }
    for (let i = 0; i < shown; i++) {
        svg('rect', { x: i * 14, y: 0, width: 10, height: 8, rx: 4, class: 'node-pip' }, n.pips);
    }
}

function applyMesh(m) {
    const ordered = orderDevices(m.devices || []);
    const key = ordered.map(d => d.deviceId + (d.hasInternet ? '+' : '-')).join(',');
    if (key !== state.layoutKey) {
        state.layoutKey = key;
        buildMesh(ordered);
    }
    ordered.forEach(renderPhone);

    const backend = state.nodes.get(BACKEND_ID);
    if (backend) {
        const n = m.idempotencyCacheSize ?? 0;
        backend.cache.textContent = 'Dedupe cache · ' + n + (n === 1 ? ' hash' : ' hashes');
    }

    const bridges = ordered.filter(d => d.hasInternet).length;
    $('mesh-meta').textContent = ordered.length + ' phones · ' + bridges + (bridges === 1 ? ' bridge' : ' bridges');
    state.mesh = { ...m, devices: ordered };
}

/* ============================================================== animations */

function easeInOut(t) { return t < 0.5 ? 8 * t * t * t * t : 1 - Math.pow(-2 * t + 2, 4) / 2; }

function makeCapsule() {
    const g = svg('g', { class: 'capsule' }, $('layer-packets'));
    svg('rect', { x: -17, y: -9, width: 34, height: 18, rx: 9, class: 'capsule-body' }, g);
    svg('use', { href: '#i-lock', x: -6, y: -6, width: 12, height: 12, class: 'capsule-lock' }, g);
    return g;
}

function pulseNode(id) {
    const n = state.nodes.get(id);
    if (!n) return;
    n.g.classList.remove('is-receiving');
    void n.g.getBBox(); // restart the CSS animation
    n.g.classList.add('is-receiving');
}

/**
 * A straight link, unless another node sits on it: then bow the link
 * around that node so packets never fly through a phone.
 */
function edgeGeometry([x1, y1], [x2, y2], others) {
    const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
    // Unit normal pointing "up" the screen.
    let nx = dy / len, ny = -dx / len;
    if (ny > 0) { nx = -nx; ny = -ny; }
    const clearance = NODE.h / 2 + 24;
    let control = 0;
    others.forEach(([ox, oy]) => {
        const t = ((ox - x1) * dx + (oy - y1) * dy) / (len * len);
        if (t <= 0.1 || t >= 0.9) return;
        const side = (ox - x1) * nx + (oy - y1) * ny;   // >0: node is above the link
        if (Math.abs(side) >= clearance) return;
        // Bow away from the node; a quadratic curve sits 2t(1-t)·C off the chord.
        const need = side > 0 ? -(clearance + side) : clearance - side;
        const c = need / (2 * t * (1 - t));
        if (Math.abs(c) > Math.abs(control)) control = c;
    });
    return { x1, y1, x2, y2, cx: (x1 + x2) / 2 + nx * control, cy: (y1 + y2) / 2 + ny * control };
}

function pointOn(g, t) {
    const u = 1 - t;
    return [u * u * g.x1 + 2 * u * t * g.cx + t * t * g.x2, u * u * g.y1 + 2 * u * t * g.cy + t * t * g.y2];
}

function anchor(id, towards) {
    const [x, y] = state.positions[id];
    if (id === BACKEND_ID) return [x - 90, y];
    if (towards === BACKEND_ID) return [x + NODE.w / 2, y];
    return [x, y];
}

function fly(fromId, toId, { duration = 700, delay = 0 } = {}) {
    return new Promise(resolve => {
        if (!state.positions[fromId] || !state.positions[toId]) return resolve();
        setTimeout(() => {
            const edge = state.edges.get(edgeKey(fromId, toId));
            const [x1, y1] = anchor(fromId, toId);
            const [x2, y2] = anchor(toId, fromId);
            // Follow the drawn link (curved ones included), in the right direction.
            const geom = edge && edge.geom;
            const reversed = geom && edgeKey(fromId, toId).split('|')[0] !== fromId;
            const at = e => geom ? pointOn(geom, reversed ? 1 - e : e) : [x1 + (x2 - x1) * e, y1 + (y2 - y1) * e];
            const cap = makeCapsule();

            if (reduced()) {
                cap.setAttribute('transform', `translate(${x2} ${y2})`);
                setTimeout(() => { cap.remove(); pulseNode(toId); resolve(); }, 160);
                return;
            }
            if (edge) edge.classList.add('is-carrying');
            let done = false;
            const finish = () => {
                if (done) return;
                done = true;
                cap.remove();
                if (edge) edge.classList.remove('is-carrying');
                pulseNode(toId);
                resolve();
            };
            const t0 = performance.now();
            const step = now => {
                if (done) return;
                const p = Math.min(1, (now - t0) / duration);
                const [px, py] = at(easeInOut(p));
                cap.setAttribute('transform', `translate(${px} ${py})`);
                if (p < 1) requestAnimationFrame(step); else finish();
            };
            requestAnimationFrame(step);
            // Browsers pause animation frames in background tabs; never let that stall the demo.
            setTimeout(finish, duration + 250);
        }, delay);
    });
}

async function popAt(id) {
    if (!state.positions[id]) return;
    const [x, y] = state.positions[id];
    const g = svg('g', { transform: `translate(${x} ${y - NODE.h / 2 - 18})` }, $('layer-packets'));
    const cap = makeCapsule();
    g.appendChild(cap);
    cap.classList.add('is-popping');
    pulseNode(id);
    await sleep(reduced() ? 150 : 900);
    g.remove();
}

function showStamp(kind, text) {
    const b = state.nodes.get(BACKEND_ID);
    if (!b) return;
    const iconFor = { ok: '#i-check', dup: '#i-shield', bad: '#i-x' };
    b.stamp.setAttribute('class', 'stamp stamp--' + kind);
    b.stampIcon.setAttribute('href', iconFor[kind]);
    b.stampText.textContent = text;
    void b.stamp.getBBox();
    b.stamp.classList.add('is-shown');
}

function countTo(el, from, to, duration = 650) {
    if (reduced() || from === to) { el.textContent = money(to); return; }
    const t0 = performance.now();
    const step = now => {
        const p = Math.min(1, (now - t0) / duration);
        const e = 1 - Math.pow(1 - p, 3);
        el.textContent = money(from + (to - from) * e);
        if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    setTimeout(() => { el.textContent = money(to); }, duration + 100);
}

/* ================================================================ accounts */

function applyAccounts(accs) {
    const first = state.accounts === null;
    const prev = new Map((state.accounts || []).map(a => [a.vpa, Number(a.balance)]));
    state.accounts = accs;

    const list = $('balances');
    const key = accs.map(a => a.vpa).join(',');
    if (key !== state.accountKey) {
        state.accountKey = key;
        list.innerHTML = accs.map(a => `
            <li class="balance-row" data-vpa="${esc(a.vpa)}">
                <span class="avatar" aria-hidden="true">${esc((a.holderName || a.vpa).charAt(0).toUpperCase())}</span>
                <span class="balance-who"><strong>${esc(a.holderName)}</strong><span>${esc(a.vpa)}</span></span>
                <span class="balance-amt">
                    <span class="balance-value">${esc(money(a.balance))}</span>
                    <span class="balance-delta" aria-hidden="true"></span>
                </span>
            </li>`).join('');
        populateSelects(accs);
    }

    accs.forEach(a => {
        const row = list.querySelector(`[data-vpa="${CSS.escape(a.vpa)}"]`);
        if (!row) return;
        const now = Number(a.balance);
        const before = prev.get(a.vpa);
        if (first || before === undefined || before === now) return;
        countTo(row.querySelector('.balance-value'), before, now);
        const delta = row.querySelector('.balance-delta');
        const diff = now - before;
        delta.textContent = (diff > 0 ? '+' : '−') + money(Math.abs(diff));
        delta.className = 'balance-delta ' + (diff > 0 ? 'is-up' : 'is-down');
    });

    updateComposeNotes();
}

function populateSelects(accs) {
    const from = $('senderVpa');
    const prevFrom = from.value;
    from.innerHTML = accs.map(a => `<option value="${esc(a.vpa)}">${esc(a.vpa)}</option>`).join('');
    from.value = accs.some(a => a.vpa === prevFrom) ? prevFrom : (accs[0] ? accs[0].vpa : '');
    from.disabled = false;
    populateReceivers();
}

/** Receiver list never contains the sender: paying yourself is not offered. */
function populateReceivers() {
    const from = $('senderVpa').value;
    const to = $('receiverVpa');
    const prevTo = to.value;
    const options = (state.accounts || []).filter(a => a.vpa !== from);
    to.innerHTML = options.map(a => `<option value="${esc(a.vpa)}">${esc(a.vpa)}</option>`).join('');
    to.value = options.some(a => a.vpa === prevTo) ? prevTo : (options[0] ? options[0].vpa : '');
    to.disabled = options.length === 0;
}

/* ================================================================== ledger */

function applyLedger(txs) {
    state.txs = txs;
    const body = $('tx-body');
    const first = state.seenTx === null;
    if (first) {
        state.seenTx = new Set();
        body.replaceChildren();
    }

    const wanted = new Set(txs.map(t => String(t.id)));
    [...body.querySelectorAll('tr[data-id]')].forEach(tr => { if (!wanted.has(tr.dataset.id)) tr.remove(); });

    // txs arrive newest first; insert any missing row at its position.
    txs.forEach((t, i) => {
        const id = String(t.id);
        let tr = body.querySelector(`tr[data-id="${CSS.escape(id)}"]`);
        if (!tr) {
            tr = buildTxRow(t);
            if (!first && !state.seenTx.has(id)) tr.classList.add('is-new');
            state.seenTx.add(id);
        }
        if (body.children[i] !== tr) body.insertBefore(tr, body.children[i] || null);
    });

    $('ledger-empty').hidden = txs.length !== 0;
}

function buildTxRow(t) {
    const tr = document.createElement('tr');
    tr.dataset.id = String(t.id);
    const ok = t.status === 'SETTLED';
    if (!ok) tr.classList.add('is-rejected');
    const hops = Number(t.hopCount);
    tr.innerHTML = `
        <td class="tx-id">${esc(t.id)}</td>
        <td>
            <span class="tx-route"><span class="vpa">${esc(t.senderVpa)}</span> <span class="arrow" aria-label="to">→</span> <span class="vpa">${esc(t.receiverVpa)}</span></span>
            <span class="tx-meta">via ${esc(t.bridgeNodeId)} · ${esc(hops)} ${hops === 1 ? 'hop' : 'hops'} · ${esc(timeOf(t.settledAt))}</span>
        </td>
        <td class="num">${esc(money(t.amount))}</td>
        <td><span class="pill ${ok ? 'pill--ok' : 'pill--bad'}">${icon(ok ? 'check' : 'x')}${ok ? 'Settled' : 'Rejected'}</span></td>`;
    return tr;
}

/* ================================================================ inspector */

function renderInspector() {
    const box = $('inspector');
    const p = state.lastPacket;
    if (!p) {
        box.innerHTML = '<p class="empty">No packet yet. Inject one to see the ciphertext that travels through the mesh.</p>';
        return;
    }
    box.innerHTML = `
        <dl class="inspect-grid">
            <dt>Packet</dt><dd>${esc(p.packetId)}</dd>
            <dt>Payment</dt><dd>${esc(p.senderVpa)} → ${esc(p.receiverVpa)} · ${esc(money(p.amount))}</dd>
            <dt>TTL</dt><dd>${esc(p.ttl)} hops left</dd>
            <dt>Injected at</dt><dd>${esc(p.injectedAt)}</dd>
            ${state.algorithm ? `<dt>Cipher</dt><dd>${esc(state.algorithm)}</dd>` : ''}
            <dt>Ciphertext</dt><dd class="cipher">${esc(p.ciphertextPreview)}</dd>
        </dl>`;
}

/* ================================================================= gating */

function meshFacts() {
    const devices = (state.mesh && state.mesh.devices) || [];
    const holders = new Map();
    devices.forEach(d => (d.packetIds || []).forEach(id => holders.set(id, (holders.get(id) || 0) + 1)));
    return {
        anyPackets: holders.size > 0,
        spreadable: [...holders.values()].some(c => c < devices.length),
        bridgeHolds: devices.some(d => d.hasInternet && (d.packetIds || []).length > 0),
        cache: (state.mesh && state.mesh.idempotencyCacheSize) || 0
    };
}

function validateCompose() {
    const errors = [];
    const from = $('senderVpa').value;
    const to = $('receiverVpa').value;
    const amountRaw = $('amount').value.trim();
    const amount = Number(amountRaw);
    const pin = $('pin').value;

    if (!state.accounts) errors.push(['senderVpa', 'Accounts are still loading.']);
    else if (!from || !to) errors.push(['receiverVpa', 'Pick a sender and a receiver.']);
    else if (from === to) errors.push(['receiverVpa', "You can't pay yourself. Pick another receiver."]);

    if (amountRaw === '' || !isFinite(amount) || amount <= 0) errors.push(['amount', 'Enter an amount above ₹0.']);
    else if (!/^\d+(\.\d{1,2})?$/.test(amountRaw)) errors.push(['amount', 'Use at most 2 decimal places.']);

    if (!/^\d{4}$/.test(pin)) errors.push(['pin', 'The UPI PIN is 4 digits.']);
    return errors;
}

function showComposeErrors(errors) {
    ['senderVpa', 'receiverVpa', 'amount', 'pin'].forEach(id => $(id).removeAttribute('aria-invalid'));
    errors.forEach(([id]) => $(id).setAttribute('aria-invalid', 'true'));
    $('compose-error').textContent = errors.length ? errors[0][1] : '';
}

function updateComposeNotes() {
    const note = $('amount-note');
    const from = (state.accounts || []).find(a => a.vpa === $('senderVpa').value);
    const amount = Number($('amount').value);
    if (!from) { note.textContent = ''; return; }
    if (isFinite(amount) && amount > Number(from.balance)) {
        note.textContent = `More than ${from.holderName}'s ${money(from.balance)}. The backend will record it as rejected.`;
        note.className = 'field-note field-note--warn';
    } else {
        note.textContent = `${from.holderName} has ${money(from.balance)}.`;
        note.className = 'field-note';
    }
}

function setGate(btn, hintEl, enabled, hint) {
    btn.disabled = !enabled;
    if (hintEl) hintEl.textContent = enabled ? '' : hint;
}

function updateGates() {
    const f = meshFacts();
    const online = state.online === true;
    const busy = state.busy;
    const offlineHint = 'Waiting for the backend.';
    const busyHint = 'Wait for the current step to finish.';

    const composeOk = validateCompose().length === 0;
    $('btn-send').disabled = !online || busy || !composeOk;

    setGate($('btn-gossip'), $('hint-2'), online && !busy && f.spreadable,
        !online ? offlineHint : busy ? busyHint
            : !f.anyPackets ? 'Inject a packet first.'
            : 'Every phone already holds every packet.');

    setGate($('btn-flush'), $('hint-3'), online && !busy && f.bridgeHolds,
        !online ? offlineHint : busy ? busyHint
            : !f.anyPackets ? 'Inject a packet, then gossip it to the bridge.'
            : 'No bridge phone holds a packet yet. Run a gossip round.');

    const canReset = online && !busy && (f.anyPackets || f.cache > 0);
    $('btn-reset').disabled = !canReset;
    $('hint-reset').textContent = canReset || !online
        ? 'Clears packets and the dedupe cache. Balances and ledger stay.'
        : 'Nothing to clear yet.';

    // Which step is next?
    const next = !f.anyPackets ? 1 : (f.bridgeHolds ? 3 : (f.spreadable ? 2 : 1));
    [1, 2, 3].forEach(n => {
        const el = $('step-' + n);
        el.classList.toggle('is-next', online && n === next);
        const done = (n === 1 && f.anyPackets) || (n === 2 && f.bridgeHolds) || (n === 3 && state.flushedSinceInject);
        el.classList.toggle('is-done', done);
    });
    $('next-step-meta').textContent = online ? 'Next: step ' + next : '';
}

/* ================================================================= results */

function setResult(step, lines) {
    $('result-' + step).innerHTML = lines.map(([kind, text, ic]) =>
        `<div class="result-line result-line--${kind}">${icon(ic)}<span>${esc(text)}</span></div>`).join('');
}

function setBusy(btn, busy) {
    state.busy = busy;
    if (btn) btn.setAttribute('aria-busy', String(busy));
    updateGates();
}

async function runAction(btn, fn) {
    if (state.busy) return;
    setBusy(btn, true);
    try {
        await fn();
    } finally {
        await refresh({ force: true });
        setBusy(btn, false);
    }
}

/* ================================================================= actions */

function sendPacket() {
    const errors = validateCompose();
    showComposeErrors(errors);
    if (errors.length) return;

    const body = {
        senderVpa: $('senderVpa').value,
        receiverVpa: $('receiverVpa').value,
        amount: parseFloat($('amount').value),
        pin: $('pin').value,
        ttl: PACKET_TTL,
        startDevice: SENDER_DEVICE
    };

    return runAction($('btn-send'), async () => {
        try {
            const r = await api('/api/demo/send', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            });
            state.lastPacket = { ...r, senderVpa: body.senderVpa, receiverVpa: body.receiverVpa, amount: body.amount };
            state.flushedSinceInject = false;
            renderInspector();
            setResult(1, [['ok', `Packet ${shortId(r.packetId)} sealed · TTL ${r.ttl} · at ${r.injectedAt}`, 'lock']]);
            setResult(2, []); setResult(3, []);
            log(`Packet ${shortId(r.packetId)} encrypted and injected at ${r.injectedAt} (TTL ${r.ttl})`, 'packet', 'lock');

            const after = await api('/api/mesh/state');
            await popAt(r.injectedAt);
            applyMesh(after);
        } catch (err) {
            setResult(1, [['bad', "Couldn't inject the packet: " + err.message, 'alert']]);
            log("Couldn't inject packet: " + err.message, 'bad', 'alert');
        }
    });
}

async function gossip() {
    return runAction($('btn-gossip'), async () => {
        try {
            const before = await api('/api/mesh/state');
            applyMesh(before);
            const r = await api('/api/mesh/gossip', { method: 'POST' });
            const after = await api('/api/mesh/state');

            // Work out who gained which packet, and send it from a phone that held it before.
            const beforeOrdered = orderDevices(before.devices);
            const heldBefore = new Map(beforeOrdered.map(d => [d.deviceId, new Set(d.packetIds)]));
            const flights = [];
            orderDevices(after.devices).forEach(d => {
                (d.packetIds || []).forEach(id => {
                    if (heldBefore.get(d.deviceId)?.has(id)) return;
                    const src = beforeOrdered.find(s => heldBefore.get(s.deviceId).has(id));
                    if (src) flights.push({ from: src.deviceId, to: d.deviceId, id });
                });
            });

            // Show packets landing one by one on a working copy of the before-state.
            const working = new Map(beforeOrdered.map(d => [d.deviceId, { ...d, packetIds: [...d.packetIds] }]));
            await Promise.all(flights.slice(0, MAX_FLIGHTS).map((f, i) =>
                fly(f.from, f.to, { duration: 750, delay: i * 70 }).then(() => {
                    const w = working.get(f.to);
                    if (w && !w.packetIds.includes(f.id)) { w.packetIds.push(f.id); renderPhone(w); }
                })));
            applyMesh(after);

            const n = r.transfers;
            const everywhere = !meshFacts().spreadable;
            setResult(2, [[n ? 'ok' : 'dup',
                n ? `${n} ${n === 1 ? 'copy' : 'copies'} made${everywhere ? ' · every phone now holds every packet' : ''}`
                  : 'No new copies. Every reachable phone already had them.',
                'gossip']]);
            log(`Gossip round: ${n} ${n === 1 ? 'transfer' : 'transfers'}`, n ? 'packet' : '', 'gossip');
        } catch (err) {
            setResult(2, [['bad', 'Gossip failed: ' + err.message, 'alert']]);
            log('Gossip failed: ' + err.message, 'bad', 'alert');
        }
    });
}

async function flushBridges() {
    return runAction($('btn-flush'), async () => {
        try {
            const r = await api('/api/mesh/flush', { method: 'POST' });
            // /mesh/flush says SETTLED when settlement ran, even if the ledger
            // recorded it as REJECTED; read the real status from the ledger.
            let txs = [];
            try { txs = await api('/api/transactions'); } catch (e) { /* fall back to outcome only */ }
            const txById = new Map(txs.map(t => [t.id, t]));

            const results = r.results || [];
            if (results.length === 0) {
                setResult(3, [['dup', 'Nothing to upload. No bridge phone holds a packet.', 'antenna']]);
                return;
            }

            const lines = [];
            await Promise.all(results.map((res, i) =>
                fly(res.bridgeNode, BACKEND_ID, { duration: 900, delay: i * 180 }).then(() => {
                    const tx = res.transactionId > 0 ? txById.get(res.transactionId) : null;
                    let kind, label, text, ic;
                    if (res.outcome === 'SETTLED' && tx && tx.status === 'REJECTED') {
                        kind = 'bad'; label = 'Rejected'; ic = 'x';
                        text = `${res.packetId} → rejected by settlement · tx #${res.transactionId}`;
                    } else if (res.outcome === 'SETTLED') {
                        kind = 'ok'; label = 'Settled'; ic = 'check';
                        text = `${res.packetId} → settled · tx #${res.transactionId}`;
                    } else if (res.outcome === 'DUPLICATE_DROPPED') {
                        kind = 'dup'; label = 'Duplicate dropped'; ic = 'shield';
                        text = `${res.packetId} → duplicate dropped · already processed`;
                    } else {
                        const why = explainReason(res.reason);
                        kind = 'bad'; label = why.label; ic = 'x';
                        text = `${res.packetId} → ${why.text}`;
                        if (res.reason) console.warn(`Upload of ${res.packetId} failed:`, res.reason);
                    }
                    showStamp(kind, label);
                    lines.push([kind, `${res.bridgeNode}: ${text}`, ic]);
                    log(`${res.bridgeNode} uploaded ${text}`,
                        kind === 'ok' ? 'ok' : kind === 'bad' ? 'bad' : '', ic);
                })));
            setResult(3, lines);
            state.flushedSinceInject = true;
        } catch (err) {
            setResult(3, [['bad', 'Upload failed: ' + err.message, 'alert']]);
            log('Upload failed: ' + err.message, 'bad', 'alert');
        }
    });
}

/**
 * Turn the backend's INVALID reason codes into plain words. The raw text
 * (sometimes a whole Hibernate exception) goes to the browser console.
 */
function explainReason(reason) {
    const r = String(reason || '');
    if (r === 'settlement_conflict' || /row count|optimistic|stale ?object/i.test(r)) {
        return {
            label: 'Conflict',
            text: 'conflict · the account kept changing under other payments. Not charged. Upload again to retry.'
        };
    }
    if (r === 'decryption_failed') return { label: 'Invalid', text: "invalid · couldn't be decrypted" };
    if (r === 'stale_packet') return { label: 'Invalid', text: 'invalid · too old (replay protection)' };
    if (r === 'future_dated') return { label: 'Invalid', text: 'invalid · dated in the future' };
    if (r.startsWith('internal_error')) return { label: 'Error', text: 'backend error · details in the browser console' };
    return { label: 'Invalid', text: 'invalid' + (r ? ' · ' + r : '') };
}

async function resetMesh() {
    return runAction($('btn-reset'), async () => {
        try {
            await api('/api/mesh/reset', { method: 'POST' });
            state.lastPacket = null;
            state.flushedSinceInject = false;
            renderInspector();
            setResult(1, []); setResult(2, []); setResult(3, []);
            log('Mesh and dedupe cache cleared', '', 'reset');
        } catch (err) {
            log('Reset failed: ' + err.message, 'bad', 'alert');
        }
    });
}

/* ================================================================== theme */

const THEMES = [
    { id: 'night', name: 'Night' },
    { id: 'day', name: 'Day' },
    { id: 'signal', name: 'Signal' }
];

function currentThemeIndex() {
    const t = document.documentElement.getAttribute('data-theme');
    return Math.max(0, THEMES.findIndex(x => x.id === t));
}

function applyTheme(index) {
    const t = THEMES[(index + THEMES.length) % THEMES.length];
    document.documentElement.setAttribute('data-theme', t.id);
    $('theme-name').textContent = t.name;
    const next = THEMES[(THEMES.indexOf(t) + 1) % THEMES.length];
    $('theme-knob').setAttribute('aria-label', `Theme: ${t.name}. Switch to ${next.name}.`);
    try { localStorage.setItem('upi-theme', t.id); } catch (e) { /* ignore */ }
}

function initThemeDial() {
    const knob = $('theme-knob');
    applyTheme(currentThemeIndex());
    knob.addEventListener('click', () => applyTheme(currentThemeIndex() + 1));
    knob.addEventListener('keydown', e => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); applyTheme(currentThemeIndex() + 1); }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); applyTheme(currentThemeIndex() - 1); }
    });
}

/* =============================================================== briefing */

const BRIEFING = [
    {
        target: '.mesh-panel',
        title: 'No signal, still paying',
        body: 'These phones are in a basement with no internet. They can only talk to each other over Bluetooth. One phone, the bridge, can reach 4G.',
        scene: `
            <svg viewBox="0 0 340 116">
                <line class="ba-dash" x1="250" y1="10" x2="250" y2="106"/>
                <text class="ba-text" x="12" y="18">NO INTERNET</text>
                <text class="ba-text ba-text--net" x="258" y="18">4G</text>
                <rect class="ba-phone" x="30" y="44" width="22" height="38" rx="4"/>
                <rect class="ba-phone" x="100" y="36" width="22" height="38" rx="4"/>
                <rect class="ba-phone" x="170" y="50" width="22" height="38" rx="4"/>
                <path class="ba-nobars" d="M36 96v-2M41 96v-4M46 96v-6"/>
                <path class="ba-nobars" d="M106 88v-2M111 88v-4M116 88v-6"/>
                <path class="ba-nobars" d="M176 102v-2M181 102v-4M186 102v-6"/>
                <rect class="ba-phone ba-phone--bridge" x="280" y="42" width="22" height="38" rx="4"/>
                <rect class="ba-phone ba-phone--bridge ba-pulse" x="280" y="42" width="22" height="38" rx="4"/>
                <path class="ba-bars" d="M284 96v-3M289 96v-6M294 96v-9M299 96v-12"/>
            </svg>`
    },
    {
        target: '#step-1',
        title: 'Seal the payment',
        body: "Pick who pays whom. The sender's phone encrypts the payment with the bank's public key, so no phone that carries it can read or change it.",
        scene: `
            <svg viewBox="0 0 340 116">
                <rect class="ba-card" x="30" y="34" width="96" height="48" rx="6"/>
                <rect class="ba-row" x="42" y="46" width="56" height="5" rx="2.5"/>
                <rect class="ba-row" x="42" y="58" width="40" height="5" rx="2.5"/>
                <rect class="ba-row" x="42" y="70" width="64" height="5" rx="2.5"/>
                <path class="ba-ink" d="M140 58h50M182 52l8 6-8 6"/>
                <g class="ba-seal">
                    <rect class="ba-packet" x="140" y="48" width="60" height="20" rx="10"/>
                </g>
                <g class="ba-lock">
                    <rect class="ba-card" x="236" y="46" width="22" height="18" rx="3"/>
                    <path class="ba-ink" d="M241 46v-5a6 6 0 0 1 12 0v5"/>
                </g>
            </svg>`
    },
    {
        target: '#step-2',
        title: 'Gossip hands it along',
        body: 'Each gossip round, every phone copies the packets it holds to the phones it can reach. Watch the capsules hop on the mesh.',
        scene: `
            <svg viewBox="0 0 340 116">
                <line class="ba-line" x1="60" y1="58" x2="170" y2="24"/>
                <line class="ba-line" x1="60" y1="58" x2="190" y2="58"/>
                <line class="ba-line" x1="60" y1="58" x2="170" y2="94"/>
                <line class="ba-line" x1="60" y1="58" x2="290" y2="58"/>
                <circle class="ba-phone" cx="60" cy="58" r="12"/>
                <circle class="ba-phone" cx="170" cy="24" r="12"/>
                <circle class="ba-phone" cx="190" cy="58" r="12"/>
                <circle class="ba-phone" cx="170" cy="94" r="12"/>
                <circle class="ba-phone ba-phone--bridge" cx="290" cy="58" r="12"/>
                <rect class="ba-packet ba-hop" style="--tx:110px;--ty:-34px" x="50" y="53" width="20" height="10" rx="5"/>
                <rect class="ba-packet ba-hop ba-hop--2" style="--tx:130px;--ty:0px" x="50" y="53" width="20" height="10" rx="5"/>
                <rect class="ba-packet ba-hop ba-hop--3" style="--tx:110px;--ty:36px" x="50" y="53" width="20" height="10" rx="5"/>
                <rect class="ba-packet ba-hop ba-hop--2" style="--tx:230px;--ty:0px" x="50" y="53" width="20" height="10" rx="5"/>
            </svg>`
    },
    {
        target: '#step-3',
        title: 'The bridge delivers',
        body: 'The bridge phone has 4G, so it uploads what it holds. The backend decrypts the packet, checks it is fresh, and moves the money.',
        scene: `
            <svg viewBox="0 0 340 116">
                <line class="ba-dash" x1="150" y1="10" x2="150" y2="106"/>
                <text class="ba-text" x="12" y="18">MESH</text>
                <text class="ba-text ba-text--net" x="158" y="18">INTERNET</text>
                <rect class="ba-phone ba-phone--bridge" x="70" y="40" width="22" height="38" rx="4"/>
                <line class="ba-line" x1="92" y1="59" x2="250" y2="59"/>
                <rect class="ba-server" x="250" y="34" width="56" height="50" rx="6"/>
                <path class="ba-ink" d="M260 48h36M260 59h36M260 70h20"/>
                <rect class="ba-packet ba-cross" x="86" y="54" width="20" height="10" rx="5"/>
                <g class="ba-stamp"><circle class="ba-card" cx="306" cy="34" r="12"/><path class="ba-ok" d="m300 34 4 4 8-8"/></g>
            </svg>`
    },
    {
        target: '.rail--right',
        title: 'Settles exactly once',
        body: 'Balances and the ledger update. Upload again and the backend recognises the same packet and drops it, so nobody pays twice.',
        scene: `
            <svg viewBox="0 0 340 116">
                <rect class="ba-card" x="170" y="14" width="150" height="88" rx="6"/>
                <rect class="ba-row" x="182" y="54" width="126" height="8" rx="4"/>
                <rect class="ba-row" x="182" y="70" width="126" height="8" rx="4"/>
                <rect class="ba-row ba-row--new ba-rowin" x="182" y="30" width="126" height="10" rx="5"/>
                <rect class="ba-phone ba-phone--bridge" x="30" y="40" width="22" height="38" rx="4"/>
                <rect class="ba-packet ba-second" x="46" y="54" width="20" height="10" rx="5"/>
                <g class="ba-shield">
                    <path class="ba-ink" d="M150 44l12 5v9c0 7-5 11-12 14-7-3-12-7-12-14v-9z"/>
                    <path class="ba-ok" d="m145 58 4 4 6-6"/>
                </g>
            </svg>`
    }
];

const briefing = { index: 0, open: false, returnFocus: null };

/* ---- polar bear guide ---- */

function bearSVG(withPaws) {
    return `
        <svg viewBox="0 0 64 64" aria-hidden="true" focusable="false">
            <circle class="bear-face" cx="15" cy="17" r="8"/>
            <circle class="bear-ear-in" cx="15" cy="17" r="4"/>
            <circle class="bear-face" cx="49" cy="17" r="8"/>
            <circle class="bear-ear-in" cx="49" cy="17" r="4"/>
            <ellipse class="bear-face" cx="32" cy="35" rx="22" ry="20"/>
            <ellipse class="bear-cheek" cx="18.5" cy="41" rx="3.6" ry="2.2"/>
            <ellipse class="bear-cheek" cx="45.5" cy="41" rx="3.6" ry="2.2"/>
            <ellipse class="bear-muzzle" cx="32" cy="43" rx="10" ry="7.5"/>
            <g class="bear-eyes">
                <circle class="bear-ink" cx="24" cy="32" r="2.5"/>
                <circle class="bear-ink" cx="40" cy="32" r="2.5"/>
                <circle class="bear-shine" cx="24.9" cy="31.1" r="0.8"/>
                <circle class="bear-shine" cx="40.9" cy="31.1" r="0.8"/>
            </g>
            <path class="bear-ink" d="M28.4 39.2c2.3-1.4 4.9-1.4 7.2 0 .2 2.4-1.6 4.1-3.6 4.4-2-.3-3.8-2-3.6-4.4Z"/>
            <path class="bear-mouth" d="M32 43.6v1.8M32 45.4c-1.3 1.6-3.1 1.7-4.4.6M32 45.4c1.3 1.6 3.1 1.7 4.4.6"/>
            ${withPaws ? `
            <ellipse class="bear-paw" cx="19" cy="56" rx="6.5" ry="4.5"/>
            <ellipse class="bear-paw" cx="45" cy="56" rx="6.5" ry="4.5"/>` : ''}
        </svg>`;
}

/** Fly a bear element from another bear's on-screen box to where it sits now. */
function travelBear(el, fromRect) {
    if (!fromRect || reduced() || !el.animate) return Promise.resolve();
    const to = el.getBoundingClientRect();
    if (!to.width) return Promise.resolve();
    const dx = (fromRect.left + fromRect.width / 2) - (to.left + to.width / 2);
    const dy = (fromRect.top + fromRect.height / 2) - (to.top + to.height / 2);
    const s = fromRect.width / to.width;
    return el.animate([
        { transform: `translate(${dx}px, ${dy}px) scale(${s})` },
        { transform: `translate(${dx * 0.5}px, ${dy * 0.5 - 40}px) scale(${(s + 1) / 2})`, offset: 0.5 },
        { transform: 'translate(0, 0) scale(1)' }
    ], { duration: 700, easing: 'cubic-bezier(0.77, 0, 0.175, 1)' }).finished.catch(() => {});
}

function popInBear(el) {
    if (reduced() || !el.animate) return;
    el.animate([
        { opacity: 0, transform: 'translateY(14px) scale(0.95)' },
        { opacity: 1, transform: 'translateY(0) scale(1)' }
    ], { duration: 420, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)' });
}

let bubbleTimer = null;

function bearTalk() {
    const dock = $('bear-dock');
    dock.classList.add('is-talking');
    clearTimeout(bubbleTimer);
    // Say it for a while, then stay quiet; hovering the bear brings it back.
    bubbleTimer = setTimeout(() => dock.classList.remove('is-talking'), 10000);
}

function bearHush() {
    clearTimeout(bubbleTimer);
    $('bear-dock').classList.remove('is-talking');
}

function nodBear() {
    const bear = $('briefing-bear');
    bear.classList.remove('is-nodding');
    void bear.offsetWidth; // restart the animation
    bear.classList.add('is-nodding');
}

/* ---- briefing open / close ---- */

function openBriefing() {
    if (briefing.open) return;
    const el = $('briefing');
    const dock = $('bear-dock');
    // If the bear is waiting by the button, it walks back onto the card.
    const fromDock = dock.classList.contains('is-away') ? null : $('bear-btn').getBoundingClientRect();
    bearHush();
    dock.classList.add('is-away');

    briefing.open = true;
    briefing.index = 0;
    briefing.returnFocus = document.activeElement;
    el.hidden = false;
    el.classList.add('is-entering');
    setTimeout(() => el.classList.remove('is-entering'), 300);
    $('briefing-dots').innerHTML = BRIEFING.map(() => '<li></li>').join('');

    // Place the card and spotlight on step 1 without sliding in from the corner.
    const card = $('briefing-card'), spot = $('briefing-spot');
    card.style.transition = 'none';
    spot.style.transition = 'none';
    showBriefingStep(0);
    void card.offsetWidth;
    card.style.transition = '';
    spot.style.transition = '';

    const bear = $('briefing-bear');
    if (fromDock) travelBear(bear, fromDock); else popInBear(bear);
    $('briefing-next').focus();
}

function closeBriefing() {
    if (!briefing.open) return;
    const fromCard = $('briefing-bear').getBoundingClientRect();
    briefing.open = false;
    $('briefing').hidden = true;

    // The bear hops off the card and settles beside the Briefing button.
    $('bear-dock').classList.remove('is-away');
    travelBear($('bear-btn'), fromCard).then(bearTalk);

    const back = briefing.returnFocus && document.contains(briefing.returnFocus) ? briefing.returnFocus : $('btn-briefing');
    back.focus();
}

function showBriefingStep(i) {
    briefing.index = i;
    const s = BRIEFING[i];
    $('briefing-count').textContent = `${i + 1} of ${BRIEFING.length}`;
    $('briefing-title').textContent = s.title;
    $('briefing-body').textContent = s.body;
    $('briefing-anim').innerHTML = s.scene;
    [...$('briefing-dots').children].forEach((d, n) => d.classList.toggle('is-current', n === i));
    $('briefing-back').disabled = i === 0;
    const last = i === BRIEFING.length - 1;
    $('briefing-next').querySelector('span').textContent = last ? 'Start using it' : 'Next';
    positionBriefing();
    if (i > 0) nodBear();
}

function positionBriefing() {
    if (!briefing.open) return;
    const target = document.querySelector(BRIEFING[briefing.index].target);
    const spot = $('briefing-spot');
    const card = $('briefing-card');
    const vw = window.innerWidth, vh = window.innerHeight, gap = 20, pad = 6;
    const cw = card.offsetWidth, ch = card.offsetHeight;

    if (!target) {
        spot.style.width = '0px'; spot.style.height = '0px';
        card.style.transform = `translate(${(vw - cw) / 2}px, ${(vh - ch) / 2}px)`;
        return;
    }
    target.scrollIntoView({ block: 'nearest' });
    const r = target.getBoundingClientRect();
    const top = Math.max(8, r.top - pad), left = Math.max(8, r.left - pad);
    const w = Math.min(vw - 16, r.width + pad * 2), h = Math.min(vh - 16, r.height + pad * 2);
    spot.style.width = w + 'px';
    spot.style.height = h + 'px';
    spot.style.transform = `translate(${left}px, ${top}px)`;

    // Place the card beside the target: right, then left, then below, then centred.
    let x, y;
    if (left + w + gap + cw <= vw - 8) { x = left + w + gap; y = top; }
    else if (left - gap - cw >= 8) { x = left - gap - cw; y = top; }
    else if (top + h + gap + ch <= vh - 8) { x = left; y = top + h + gap; }
    else { x = (vw - cw) / 2; y = vh - ch - 16; }
    x = Math.min(Math.max(8, x), vw - cw - 8);
    // Leave room above the card for the bear peeking over its top edge.
    y = Math.min(Math.max(56, y), vh - ch - 8);
    card.style.transform = `translate(${x}px, ${y}px)`;
}

function initBriefing() {
    $('briefing-bear').innerHTML = bearSVG(true);
    $('bear-btn').innerHTML = bearSVG(false);
    $('btn-briefing').addEventListener('click', openBriefing);
    $('bear-btn').addEventListener('click', openBriefing);
    $('bear-bubble').addEventListener('click', openBriefing);
    $('briefing-skip').addEventListener('click', closeBriefing);
    $('briefing-back').addEventListener('click', () => { if (briefing.index > 0) showBriefingStep(briefing.index - 1); });
    $('briefing-next').addEventListener('click', () => {
        if (briefing.index < BRIEFING.length - 1) showBriefingStep(briefing.index + 1);
        else closeBriefing();
    });
    $('briefing').addEventListener('keydown', e => {
        if (e.key === 'Escape') { e.preventDefault(); closeBriefing(); }
        else if (e.key === 'ArrowRight') { e.preventDefault(); $('briefing-next').click(); }
        else if (e.key === 'ArrowLeft' && briefing.index > 0) { e.preventDefault(); $('briefing-back').click(); }
        else if (e.key === 'Tab') {
            // Keep focus inside the dialog.
            const items = [...$('briefing-card').querySelectorAll('button:not(:disabled)')];
            const firstEl = items[0], lastEl = items[items.length - 1];
            if (e.shiftKey && document.activeElement === firstEl) { e.preventDefault(); lastEl.focus(); }
            else if (!e.shiftKey && document.activeElement === lastEl) { e.preventDefault(); firstEl.focus(); }
        }
    });
    window.addEventListener('resize', positionBriefing);

    // Open on every page load; "Skip briefing" (or Esc) closes it.
    setTimeout(openBriefing, 500);
}

/* ================================================================== wiring */

$('compose').addEventListener('submit', e => { e.preventDefault(); sendPacket(); });
$('btn-gossip').addEventListener('click', gossip);
$('btn-flush').addEventListener('click', flushBridges);
$('btn-reset').addEventListener('click', resetMesh);
$('btn-retry').addEventListener('click', () => refresh());

// Keep the PIN to digits before anything validates it.
$('pin').addEventListener('input', e => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4); });
$('senderVpa').addEventListener('change', () => { populateReceivers(); onComposeInput(); });
['receiverVpa', 'amount', 'pin'].forEach(id => $(id).addEventListener('input', onComposeInput));

function onComposeInput() {
    // The send button stays disabled while the form is invalid, so say why right away.
    showComposeErrors(validateCompose());
    updateComposeNotes();
    updateGates();
}

$('api-origin').textContent = API_BASE || location.origin;
initThemeDial();
initBriefing();
renderInspector();
updateGates();
refresh();
setInterval(() => { if (!state.busy && !document.hidden) refresh(); }, POLL_MS);
