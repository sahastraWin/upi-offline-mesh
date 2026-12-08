/* ===================================================================
 * UPI Offline Mesh - frontend
 *
 * Works in THREE ways, with no build step:
 *   1. http://localhost:8080          (Spring Boot serves this folder)  <- easiest
 *   2. Double-click frontend/index.html          (file://)
 *   3. VS Code / Antigravity "Live Server" (e.g. http://127.0.0.1:5500)
 * In cases 2 and 3 it talks to the backend at http://localhost:8080.
 * To point at a different backend, set window.UPI_API_BASE before this script.
 * =================================================================== */

const API_BASE = (typeof window.UPI_API_BASE === 'string')
    ? window.UPI_API_BASE
    : ((location.protocol.startsWith('http') && location.port === '8080')
        ? ''
        : 'http://localhost:8080');

/* ----------------------------- helpers ----------------------------- */

async function api(path, options) {
    const res = await fetch(API_BASE + path, options);
    if (!res.ok) throw new Error(res.status + ' ' + res.statusText);
    return res.json();
}

function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    ));
}

function log(msg) {
    const el = document.getElementById('log');
    el.textContent = '[' + new Date().toLocaleTimeString() + '] ' + msg + '\n' + el.textContent;
}

function setStatus(ok) {
    const el = document.getElementById('status');
    if (ok) {
        el.className = 'status status-ok';
        el.textContent = '🟢 Backend connected';
    } else {
        el.className = 'status status-down';
        el.textContent = '🔴 Backend not reachable at ' + (API_BASE || location.origin)
            + ' — start it with mvnw spring-boot:run';
    }
}

/* ----------------------------- refresh ----------------------------- */

async function refresh() {
    try {
        const [m, accs, txs] = await Promise.all([
            api('/api/mesh/state'),
            api('/api/accounts'),
            api('/api/transactions')
        ]);
        setStatus(true);

        document.getElementById('devices').innerHTML = m.devices.map(d => `
            <div class="device ${d.hasInternet ? 'bridge' : 'offline'}">
                <strong>${esc(d.deviceId)}</strong>
                <span class="badge ${d.hasInternet ? 'badge-online' : 'badge-offline'}">
                    ${d.hasInternet ? '🌐 4G' : '🚫 OFFLINE'}
                </span>
                <span class="small">holding ${esc(d.packetCount)} packet(s)</span>
                <div>${d.packetIds.map(id => `<span class="packet-id">${esc(id)}</span>`).join('')}</div>
            </div>
        `).join('');

        document.getElementById('cacheInfo').textContent =
            'Idempotency cache size: ' + m.idempotencyCacheSize;

        document.querySelector('#accounts-table tbody').innerHTML = accs.map(a => `
            <tr><td>${esc(a.vpa)}</td><td>${esc(a.holderName)}</td>
                <td class="balance">₹${parseFloat(a.balance).toFixed(2)}</td></tr>
        `).join('');

        document.querySelector('#tx-table tbody').innerHTML = txs.map(t => `
            <tr>
                <td>${esc(t.id)}</td><td>${esc(t.senderVpa)}</td><td>${esc(t.receiverVpa)}</td>
                <td class="balance">₹${parseFloat(t.amount).toFixed(2)}</td>
                <td class="status-${esc(t.status)}">${esc(t.status)}</td>
                <td>${esc(t.bridgeNodeId)}</td><td>${esc(t.hopCount)}</td>
                <td class="small">${new Date(t.settledAt).toLocaleTimeString()}</td>
            </tr>
        `).join('');
    } catch (err) {
        setStatus(false);
    }
}

/* ----------------------------- actions ----------------------------- */

async function sendPacket() {
    const body = {
        senderVpa: document.getElementById('senderVpa').value,
        receiverVpa: document.getElementById('receiverVpa').value,
        amount: parseFloat(document.getElementById('amount').value),
        pin: document.getElementById('pin').value,
        ttl: 5,
        startDevice: 'phone-alice'
    };
    try {
        const r = await api('/api/demo/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        log(`📤 Packet ${r.packetId.substring(0, 8)} encrypted & injected at ${r.injectedAt} (TTL ${r.ttl})`);
        log(`   ciphertext (truncated): ${r.ciphertextPreview}`);
    } catch (err) {
        log('❌ Could not inject packet: ' + err.message + ' (check amount and that the backend is running)');
    }
    refresh();
}

async function gossip() {
    try {
        const r = await api('/api/mesh/gossip', { method: 'POST' });
        log(`🔄 Gossip: ${r.transfers} transfer(s) — ${JSON.stringify(r.deviceCounts)}`);
    } catch (err) {
        log('❌ Gossip failed: ' + err.message);
    }
    refresh();
}

async function flushBridges() {
    try {
        const r = await api('/api/mesh/flush', { method: 'POST' });
        log(`📡 ${r.uploadsAttempted} bridge upload(s):`);
        r.results.forEach(res => {
            log(`   ${res.bridgeNode} packet ${res.packetId} → ${res.outcome}` +
                (res.reason ? ` (${res.reason})` : ''));
        });
    } catch (err) {
        log('❌ Upload failed: ' + err.message);
    }
    refresh();
}

async function resetMesh() {
    try {
        await api('/api/mesh/reset', { method: 'POST' });
        log('🗑 mesh + idempotency cache cleared');
    } catch (err) {
        log('❌ Reset failed: ' + err.message);
    }
    refresh();
}

/* ------------------------------ wiring ------------------------------ */

document.getElementById('btn-send').addEventListener('click', sendPacket);
document.getElementById('btn-gossip').addEventListener('click', gossip);
document.getElementById('btn-flush').addEventListener('click', flushBridges);
document.getElementById('btn-reset').addEventListener('click', resetMesh);

refresh();
setInterval(refresh, 3000);
