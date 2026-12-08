<div align="center">

<img src="docs/assets/banner.svg" alt="UPI Offline Mesh: an encrypted payment hops between phones with no internet, crosses to the backend through a 4G bridge phone, and settles" width="100%">

<br>

**Send a UPI payment from a basement with zero signal.**<br>
The payment is sealed on the sender's phone, passed hand to hand over Bluetooth,<br>
and settled the moment any phone in the crowd reaches 4G. Exactly once.

<br>

![Java 25](https://img.shields.io/badge/Java-25-E4E9EE?style=for-the-badge&logo=openjdk&logoColor=white&labelColor=0B0F14)
![Spring Boot 4.2](https://img.shields.io/badge/Spring_Boot-4.2-3FCF8E?style=for-the-badge&logo=springboot&logoColor=white&labelColor=0B0F14)
![RSA-OAEP + AES-GCM](https://img.shields.io/badge/Crypto-RSA--OAEP_+_AES--256--GCM-F2A93B?style=for-the-badge&labelColor=0B0F14)
![No build step](https://img.shields.io/badge/Frontend-no_build_step-A3AEB9?style=for-the-badge&labelColor=0B0F14)

<br>

[**Quick start**](#-quick-start) &nbsp;·&nbsp;
[**How it works**](#-how-it-works) &nbsp;·&nbsp;
[**The dashboard**](#-the-dashboard) &nbsp;·&nbsp;
[**Security model**](#-security-model) &nbsp;·&nbsp;
[**API**](#-api-reference) &nbsp;·&nbsp;
[**Tests**](#-tests)

</div>

<br>

## ✦ The idea in 30 seconds

<table>
<tr>
<td width="33%" valign="top">

### ① Seal

Alice is underground with no signal. Her phone builds the payment, hashes her PIN, and **encrypts everything with the bank's public key**. No phone that carries it can read or change it.

</td>
<td width="33%" valign="top">

### ② Gossip

Phones nearby swap packets over Bluetooth. Each copy carries a **TTL** so it can't circulate forever. Strangers' phones become couriers without seeing what they carry.

</td>
<td width="33%" valign="top">

### ③ Settle once

The first phone that reaches 4G uploads what it holds. The backend decrypts, checks freshness, and **settles exactly once**, even if ten phones deliver the same packet at the same instant.

</td>
</tr>
</table>

> [!NOTE]
> This is a **software simulation** of the mesh: the five phones are virtual devices inside the Spring Boot app.
> The encryption, idempotency, and settlement code are real and covered by tests.

<br>

## ⚡ Quick start

<table>
<tr><td>

**You need**

- **JDK 25** &nbsp;→&nbsp; `java -version` should say 25
- Internet on the first run, so Maven can download dependencies
- Nothing else. Maven ships with the repo, and the frontend has no build step.

</td></tr>
</table>

**1 · Start the backend**

```powershell
cd backend
.\mvnw.cmd spring-boot:run          # Windows
```

```bash
cd backend
chmod +x mvnw && ./mvnw spring-boot:run   # macOS / Linux
```

The API comes up on **http://localhost:8080** with an in-memory H2 database and four demo accounts.

**2 · Open the dashboard**

Open `frontend/index.html` in your browser: double-click it, or use a Live Server extension.
It finds the backend at `http://localhost:8080` on its own.

<details>
<summary><b>Prefer to have the backend serve the dashboard too?</b></summary>

<br>

Start it from `backend/` and point the static folder at `../frontend`:

```powershell
.\mvnw.cmd spring-boot:run "-Dspring-boot.run.arguments=--spring.web.resources.static-locations=file:../frontend/"
```

Then the dashboard is at **http://localhost:8080**.

</details>

<details>
<summary><b>Using MySQL instead of H2</b></summary>

<br>

Start MySQL, then run with the `mysql` profile. The `upimesh` database is created on first run.

```powershell
$env:MYSQL_USER = "root"; $env:MYSQL_PASSWORD = "root"
.\mvnw.cmd spring-boot:run "-Dspring-boot.run.profiles=mysql"
```

`MYSQL_USER` and `MYSQL_PASSWORD` default to `root` / `root`.

</details>

<br>

## ✦ How it works

```mermaid
flowchart LR
    subgraph offline["No internet · Bluetooth only"]
        direction LR
        A["phone-alice<br/><i>sender</i>"]
        S1["phone-stranger1"]
        S2["phone-stranger2"]
        S3["phone-stranger3"]
        B["phone-bridge<br/><i>has 4G</i>"]
        A <-.-> S1 & S2 & S3 & B
    end
    B ==>|"POST /api/bridge/ingest"| API["Spring Boot backend"]
    API --> I{"Seen this<br/>packet hash?"}
    I -->|yes| D["Drop as duplicate"]
    I -->|no| X["Decrypt<br/>check freshness"]
    X --> L[("Ledger<br/>debit + credit")]
```

**One packet's journey through the backend**

```mermaid
sequenceDiagram
    autonumber
    participant P as Sender phone
    participant M as Mesh phones
    participant BR as Bridge phone (4G)
    participant BE as Backend
    participant DB as Ledger

    P->>P: Hash PIN, add nonce and timestamp
    P->>P: Encrypt with bank's RSA public key<br/>(RSA-OAEP wraps an AES-256-GCM key)
    P->>M: Hand packet to nearby phones (TTL 5)
    M->>BR: Copies spread, TTL drops per hop
    BR->>BE: Upload ciphertext
    BE->>BE: SHA-256 of ciphertext, claim it atomically
    alt already claimed
        BE-->>BR: DUPLICATE_DROPPED
    else first delivery
        BE->>BE: Decrypt, reject if stale or future-dated
        BE->>DB: Debit and credit in one transaction
        DB-->>BE: SETTLED (or REJECTED if the balance is too low)
        BE-->>BR: Outcome + transaction id
    end
```

> [!TIP]
> In the simulator every phone can reach every other phone, so one gossip round delivers a packet everywhere and the ledger shows **1 hop**.
> The TTL logic is still there: a real, sparser mesh would use it.

<br>

## ✦ The dashboard

A single-screen **network control room**, built with plain HTML, CSS and JavaScript. No framework, no CDN, no build step.

<table>
<tr>
<td width="50%" valign="top">

#### Left · Payment steps
Compose and encrypt → Gossip round → Bridge uploads.
Each button is **disabled until its step is possible** and says why.
The step to do next is highlighted.

#### Centre · The mesh
Every phone, every Bluetooth link, and the dashed **signal boundary**.
Encrypted packets fly along the links when you gossip, and cross to the backend when the bridge uploads.

</td>
<td width="50%" valign="top">

#### Right · Money
Live **balances**, with each change counting up or down,
and the **ledger** of the latest 20 transactions, newest first.

#### Bottom · Inspector and activity
The real ciphertext preview, packet ID, TTL and cipher suite,
plus a timestamped log of everything that happened.

</td>
</tr>
</table>

### Things worth trying

| Try this | What you'll see |
|---|---|
| **Upload twice** | The second upload is dropped as a duplicate. No new ledger row, no double charge. |
| **Pay more than the sender has** | The packet still travels, then the ledger records it as **Rejected**. |
| **Send several payments from one account, then upload** | They all settle. Conflicting updates are retried, not lost. |
| **Stop the backend** | The dashboard says so, shows the start command, and reconnects on its own. |

### Small touches

- **Briefing** · a five-step animated tour that opens on every visit. *Skip briefing* closes it; the top-bar button replays it.
- **A polar bear guide** · it rides the Briefing card, then waits beside the Briefing button with a *"New? Click here"* bubble.
- **Theme dial** · a three-position knob in the top bar: **Night**, **Day**, and **Signal** (red, blue and white). Your choice is remembered.
- **Reduced motion** · with your OS setting on, packets appear instead of flying, and nothing loops.

<br>

## ✦ Security model

| Layer | What it does | Where |
|---|---|---|
| 🔐 **Hybrid encryption** | RSA-2048 / OAEP-SHA256 wraps a fresh AES-256-GCM key per packet. Relay phones see only ciphertext. | `crypto/HybridCryptoService` |
| 🧂 **PIN hashing** | The PIN travels only as a SHA-256 hash, inside the ciphertext. | `service/DemoService` |
| 🪪 **Idempotency** | The SHA-256 of each ciphertext is claimed atomically. Later copies are dropped. | `service/IdempotencyService` |
| 🧱 **DB fallback** | `packetHash` has a unique index, in case the cache ever misses. | `model/Transaction` |
| ⏱ **Replay protection** | Packets older than 24 h, or dated in the future, are rejected. | `service/BridgeIngestionService` |
| ⚖️ **Atomic settlement** | Debit and credit happen in one transaction. `@Version` optimistic locking stops lost updates; conflicts are retried. | `service/SettlementService` |

<details>
<summary><b>⚠️ Demo-only shortcuts. Read before deploying anything.</b></summary>

<br>

- **Everything is open.** Spring Security is on the classpath but allows every request, CSRF is off, and CORS accepts any origin.
- **The RSA key pair is regenerated at every start.** Packets sealed before a restart can't be decrypted after it.
- **The idempotency cache lives in memory.** Production would use something shared, such as Redis `SET NX EX`.
- **The sender phone is simulated by the server.** In a real app the phone would encrypt locally with a published public key.
- **Bridge nodes aren't authenticated.** A real `/api/bridge/ingest` needs API keys, mTLS or signed tokens.

</details>

<br>

## ✦ API reference

<details open>
<summary><b>Endpoints</b></summary>

<br>

| Method | Path | Purpose |
|:---:|---|---|
| `GET` | `/api/health` | Liveness check |
| `GET` | `/api/server-key` | Public key, algorithm and hybrid scheme |
| `GET` | `/api/accounts` | All accounts and balances |
| `GET` | `/api/transactions` | Latest 20 transactions, newest first |
| `POST` | `/api/demo/send` | Build, encrypt and inject a packet at the sender's phone |
| `GET` | `/api/mesh/state` | Every device, whether it has internet, and the packets it holds |
| `POST` | `/api/mesh/gossip` | Run one gossip round |
| `POST` | `/api/mesh/flush` | Every bridge uploads what it holds, in parallel |
| `POST` | `/api/mesh/reset` | Clear all packets and the idempotency cache |
| `POST` | `/api/bridge/ingest` | **The real endpoint** a bridge phone would call |

</details>

<details>
<summary><b>Example · send a payment</b></summary>

<br>

```http
POST /api/demo/send
Content-Type: application/json

{
  "senderVpa": "alice@demo",
  "receiverVpa": "bob@demo",
  "amount": 500,
  "pin": "1234",
  "ttl": 5,
  "startDevice": "phone-alice"
}
```

```json
{
  "packetId": "3f9a2c1d-…",
  "ciphertextPreview": "kQ2vX9bL0aR7…",
  "ttl": 5,
  "injectedAt": "phone-alice"
}
```

</details>

<details>
<summary><b>Example · a bridge delivering a packet</b></summary>

<br>

```http
POST /api/bridge/ingest
Content-Type: application/json
X-Bridge-Node-Id: phone-bridge
X-Hop-Count: 1

{ "packetId": "…", "ttl": 4, "createdAt": 1765200000000, "ciphertext": "…" }
```

The response `outcome` is `SETTLED`, `DUPLICATE_DROPPED` or `INVALID` (with a `reason`).

</details>

<details>
<summary><b>Demo data</b></summary>

<br>

| Account | Holder | Starting balance |
|---|---|---:|
| `alice@demo` | Alice | ₹5,000.00 |
| `bob@demo` | Bob | ₹1,000.00 |
| `carol@demo` | Carol | ₹2,500.00 |
| `dave@demo` | Dave | ₹500.00 |

Phones: `phone-alice` (sender), `phone-stranger1`, `phone-stranger2`, `phone-stranger3` (relays), and `phone-bridge` (has 4G).
With H2, everything resets when the backend restarts.

</details>

<br>

## ✦ Tests

```powershell
cd backend
.\mvnw.cmd test
```

| Test | Proves |
|---|---|
| `singlePacketDeliveredByThreeBridgesSettlesExactlyOnce` | Three bridges uploading the same packet at the same instant → one settlement, two duplicates. |
| `concurrentPaymentsFromOneSenderAllSettle` | Five different payments from one account at once → all five settle, balances add up. |
| `releasedClaimCanBeClaimedAgain` | A packet whose settlement failed can be delivered again. |
| `tamperedCiphertextIsRejected` | Flipping one character of the ciphertext → `INVALID`. |
| `encryptDecryptRoundTrip` | What goes in comes back out, field for field. |

<br>

## ✦ Project structure

```text
upi-offline-mesh/
├── backend/                         Spring Boot 4.2 · Java 25 · Maven wrapper
│   └── src/
│       ├── main/java/com/upi/springboot/
│       │   ├── config/              Scheduling, open-for-demo security and CORS
│       │   ├── controller/          ApiController: the whole REST surface
│       │   ├── crypto/              RSA key holder, hybrid RSA-OAEP + AES-GCM
│       │   ├── model/               Account, Transaction, MeshPacket, PaymentInstruction
│       │   └── service/             Ingestion, settlement, idempotency, mesh simulator
│       ├── main/resources/          H2 (default) and MySQL profiles
│       └── test/java/…              Concurrency, tamper and crypto tests
├── frontend/                        The control-room dashboard
│   ├── index.html                   Layout and inline SVG icon sprite
│   ├── css/style.css                Tokens and the Night, Day and Signal themes
│   └── js/app.js                    Polling, mesh drawing, animations, Briefing
└── docs/assets/banner.svg           The animated banner above
```

<br>

<div align="center">

<sub>Built as a demo of offline-first payments: encryption, gossip, and exactly-once settlement.<br>
Not affiliated with NPCI or any bank. Don't move real money with it.</sub>

</div>
