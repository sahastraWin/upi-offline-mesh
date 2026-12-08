# 📡 UPI Without Internet — Spring Boot 4.2 + Java 25

Offline UPI payments over a Bluetooth-style mesh (software simulator).
Encrypted packets hop phone-to-phone until one with internet uploads them to this backend,
which de-duplicates (idempotency), decrypts, and settles each payment **exactly once**.

```
springboot/
├── pom.xml                      Spring Boot 4.2.0, Java 25
├── mvnw / mvnw.cmd              Maven wrapper (no Maven install needed)
├── frontend/                    🎨 dashboard (plain HTML + CSS + JS, no build step)
│   ├── index.html
│   ├── css/style.css
│   └── js/app.js
└── src/
    ├── main/java/com/upi/springboot/
    │   ├── SpringbootApplication.java
    │   ├── config/        AppConfig, SecurityConfig (open for demo + CORS)
    │   ├── controller/    ApiController (REST API)
    │   ├── crypto/        ServerKeyHolder, HybridCryptoService (RSA-OAEP + AES-256-GCM)
    │   ├── model/         Account, Transaction, MeshPacket, PaymentInstruction + repositories
    │   └── service/       BridgeIngestionService, SettlementService, IdempotencyService,
    │                      MeshSimulatorService, VirtualDevice, DemoService
    ├── main/resources/
    │   ├── application.properties          (H2 in-memory — default)
    │   └── application-mysql.properties    (optional MySQL profile)
    └── test/java/com/upi/springboot/
        ├── SpringbootApplicationTests.java
        └── IdempotencyConcurrencyTest.java
```

## ✅ Requirements
- **JDK 25** (`java -version` must say 25) — e.g. `winget install EclipseAdoptium.Temurin.25.JDK`
- Internet on the first run (Maven downloads dependencies)

## ▶️ Run (from the folder containing pom.xml)

```powershell
# Windows
.\mvnw.cmd spring-boot:run
```
```bash
# Mac / Linux
chmod +x mvnw && ./mvnw spring-boot:run
```

Open **http://localhost:8080** — the backend serves the `frontend/` folder.

You can also open `frontend/index.html` directly, or use a Live Server extension;
the page then talks to the backend at `http://localhost:8080` (CORS is enabled).

## 🎮 Using the dashboard
1. **Inject into Mesh** — creates and encrypts a payment on `phone-alice`
2. **Run Gossip Round** — every phone copies the packet (TTL drops per hop)
3. **Bridges Upload to Backend** — the 4G phone uploads; the payment settles once
4. Watch **Account Balances** and the **Transaction Ledger** update

## 🧪 Tests
```
.\mvnw.cmd clean test
```
Proves: 3 bridges delivering the same packet at once settle exactly **once**; tampered
ciphertext is rejected; encrypt → decrypt round-trips.

## 🗄 Databases
| Mode | How |
|---|---|
| **H2** (default) | nothing to do. Console: http://localhost:8080/h2-console · URL `jdbc:h2:mem:upimesh` · user `sa` · empty password |
| **MySQL** | start MySQL, then `.\mvnw.cmd spring-boot:run "-Dspring-boot.run.profiles=mysql"` (env vars `MYSQL_USER`, `MYSQL_PASSWORD`, defaults root/root; DB `upimesh` is auto-created) |

## 🔌 API
`GET /api/health` · `GET /api/server-key` · `GET /api/accounts` · `GET /api/transactions`
`POST /api/demo/send` · `GET /api/mesh/state` · `POST /api/mesh/gossip` · `POST /api/mesh/flush` · `POST /api/mesh/reset`
`POST /api/bridge/ingest` (the real endpoint; headers `X-Bridge-Node-Id`, `X-Hop-Count`)

## ⚠️ Demo-only choices
Spring Security is on the classpath but configured to allow everything (`SecurityConfig`).
The RSA keypair is regenerated at every startup. The idempotency cache is in memory
(production: Redis). Do not deploy as-is.
