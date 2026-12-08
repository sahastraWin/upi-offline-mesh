# Backend · UPI Offline Mesh

> [!TIP]
> **Start with the [main README](../README.md).** It explains the project, the dashboard, and the security model.
> This page covers only the Spring Boot backend.

The backend simulates the phone mesh, receives packets from bridge phones, and settles each payment **exactly once**.
It is built with Spring Boot 4.2 and Java 25, with H2 by default and MySQL as an option.

<br>

## Run it

You need **JDK 25** (`java -version` should say 25). Maven comes with the repo.

```powershell
.\mvnw.cmd spring-boot:run              # Windows
```

```bash
chmod +x mvnw && ./mvnw spring-boot:run # macOS / Linux
```

The API listens on **http://localhost:8080**. Then open `../frontend/index.html` for the dashboard.

<details>
<summary><b>Serve the dashboard from the backend too</b></summary>

<br>

```powershell
.\mvnw.cmd spring-boot:run "-Dspring-boot.run.arguments=--spring.web.resources.static-locations=file:../frontend/"
```

The dashboard is then at **http://localhost:8080**.
The default setting looks for `./frontend` relative to the folder the app starts in, and that's `backend/`, so it needs this override.

</details>

<br>

## Test it

```powershell
.\mvnw.cmd test
```

| Test | Proves |
|---|---|
| `singlePacketDeliveredByThreeBridgesSettlesExactlyOnce` | The same packet from 3 bridges at once settles once; the other 2 are duplicates. |
| `concurrentPaymentsFromOneSenderAllSettle` | 5 payments from one account at once all settle, and the balances add up. |
| `releasedClaimCanBeClaimedAgain` | A packet whose settlement failed can be delivered again. |
| `tamperedCiphertextIsRejected` | One changed character in the ciphertext gives `INVALID`. |
| `encryptDecryptRoundTrip` | Encrypting then decrypting returns the same payment. |
| `contextLoads` | The application starts. |

<br>

## How a packet is processed

`BridgeIngestionService.ingest()` handles every upload:

1. **Hash** the ciphertext with SHA-256.
2. **Claim** the hash in `IdempotencyService`. If it's already claimed, return `DUPLICATE_DROPPED`.
3. **Decrypt** with `HybridCryptoService` (RSA-OAEP unwraps an AES-256-GCM key). If that fails, return `INVALID · decryption_failed`.
4. **Check freshness.** Older than `upi.mesh.packet-max-age-seconds`, or more than 5 minutes in the future, gives `INVALID`.
5. **Settle** in `SettlementService`, in one database transaction: debit, credit, ledger row.
   - Too little balance: the transaction is recorded as `REJECTED`.
   - Two payments from one account collide (`@Version` optimistic locking): the settlement is **retried** up to 5 times.
   - If settlement still fails, the claim is **released**, so the same packet can be uploaded again later.

<br>

## Configure it

Settings live in `src/main/resources/application.properties`.

| Property | Default | Meaning |
|---|---|---|
| `server.port` | `8080` | HTTP port |
| `upi.mesh.idempotency-ttl-seconds` | `86400` | How long a packet hash is remembered |
| `upi.mesh.packet-max-age-seconds` | `86400` | Packets older than this are rejected as replays |
| `spring.web.resources.static-locations` | `classpath:/static/,file:./frontend/` | Where static files are served from |

<details>
<summary><b>H2 console and MySQL</b></summary>

<br>

**H2 (default).** Data is in memory and resets on restart.
Console: **http://localhost:8080/h2-console** · JDBC URL `jdbc:h2:mem:upimesh` · user `sa` · empty password.

**MySQL.** Start MySQL, then:

```powershell
$env:MYSQL_USER = "root"; $env:MYSQL_PASSWORD = "root"
.\mvnw.cmd spring-boot:run "-Dspring-boot.run.profiles=mysql"
```

The `upimesh` database is created automatically. `MYSQL_USER` and `MYSQL_PASSWORD` default to `root` / `root`.

</details>

<br>

## Code map

```text
src/main/java/com/upi/springboot/
├── SpringbootApplication.java
├── config/
│   ├── AppConfig.java              Enables scheduling (idempotency cache eviction)
│   └── SecurityConfig.java         Open for the demo: all requests allowed, CORS for /api/**
├── controller/
│   └── ApiController.java          Every REST endpoint
├── crypto/
│   ├── ServerKeyHolder.java        RSA-2048 key pair, new at every start
│   └── HybridCryptoService.java    RSA-OAEP + AES-256-GCM encrypt and decrypt
├── model/
│   ├── Account.java                Balance with @Version optimistic locking
│   ├── Transaction.java            Ledger row; packetHash has a unique index
│   ├── MeshPacket.java             What travels between phones
│   ├── PaymentInstruction.java     What's inside the ciphertext
│   └── *Repository.java            Spring Data JPA repositories
└── service/
    ├── BridgeIngestionService.java Hash → claim → decrypt → freshness → settle
    ├── SettlementService.java      Debit and credit in one transaction
    ├── IdempotencyService.java     Atomic claim and release of packet hashes
    ├── MeshSimulatorService.java   Five virtual phones and the gossip rounds
    ├── VirtualDevice.java          One simulated phone
    └── DemoService.java            Seeds accounts; builds packets as a phone would
```

The full endpoint list is in the main README's [API reference](../README.md#-api-reference).

<br>

> [!WARNING]
> **Demo only.** Every request is allowed, the RSA key changes on each restart, the idempotency cache is in memory,
> and bridge phones aren't authenticated. See the main README's [security model](../README.md#-security-model) before reusing any of this.
