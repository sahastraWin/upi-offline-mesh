package com.upi.springboot.service;

import com.upi.springboot.crypto.HybridCryptoService;
import com.upi.springboot.model.MeshPacket;
import com.upi.springboot.model.PaymentInstruction;
import com.upi.springboot.model.Transaction;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.OptimisticLockingFailureException;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.util.concurrent.ThreadLocalRandom;

/**
 * The server-side pipeline for one inbound packet:
 *   1. Hash the ciphertext
 *   2. Claim the hash in the idempotency cache (duplicate -> drop)
 *   3. Decrypt (failure -> reject)
 *   4. Freshness check (replay protection)
 *   5. Settle (retried on optimistic-lock conflicts; the claim is released if it fails)
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class BridgeIngestionService {

    private final HybridCryptoService crypto;
    private final IdempotencyService idempotency;
    private final SettlementService settlement;

    private static final int MAX_SETTLE_ATTEMPTS = 5;

    @Value("${upi.mesh.packet-max-age-seconds:86400}")
    private long maxAgeSeconds;

    public IngestResult ingest(MeshPacket packet, String bridgeNodeId, int hopCount) {
        try {
            String packetHash = crypto.hashCiphertext(packet.getCiphertext());
            String shortHash = packetHash.substring(0, 12) + "...";

            // ---- Idempotency gate ----
            if (!idempotency.claim(packetHash)) {
                log.info("DUPLICATE packet {} from bridge {} — dropped", shortHash, bridgeNodeId);
                return IngestResult.duplicate(packetHash);
            }

            // ---- Decrypt ----
            PaymentInstruction instruction;
            try {
                instruction = crypto.decrypt(packet.getCiphertext());
            } catch (Exception e) {
                log.warn("Decryption failed for packet {}: {}", shortHash, e.getMessage());
                return IngestResult.invalid(packetHash, "decryption_failed");
            }

            // ---- Freshness check (replay protection) ----
            long ageSeconds = (Instant.now().toEpochMilli() - instruction.getSignedAt()) / 1000;
            if (ageSeconds > maxAgeSeconds) {
                log.warn("Packet {} too old ({}s), rejected", shortHash, ageSeconds);
                return IngestResult.invalid(packetHash, "stale_packet");
            }
            if (ageSeconds < -300) { // small clock-skew tolerance
                return IngestResult.invalid(packetHash, "future_dated");
            }

            // ---- Settle ----
            Transaction tx;
            try {
                tx = settleWithRetry(instruction, packetHash, bridgeNodeId, hopCount, shortHash);
            } catch (Exception e) {
                // Settlement runs in one DB transaction, so a failure here committed nothing.
                // Give the hash back so a later upload of this packet can still settle it,
                // instead of being dropped as a duplicate of a payment that never happened.
                idempotency.release(packetHash);
                if (isOptimisticLockConflict(e)) {
                    log.warn("Packet {} still conflicting after {} attempts; claim released for retry",
                            shortHash, MAX_SETTLE_ATTEMPTS);
                    return IngestResult.invalid(packetHash, "settlement_conflict");
                }
                log.error("Settlement failed for packet {}; claim released: {}", shortHash, e.getMessage(), e);
                return IngestResult.invalid(packetHash, "internal_error: " + e.getMessage());
            }
            return IngestResult.settled(packetHash, tx);

        } catch (Exception e) {
            log.error("Ingestion error: {}", e.getMessage(), e);
            return IngestResult.invalid("?", "internal_error: " + e.getMessage());
        }
    }

    /**
     * Two payments from the same account settling at once both read the account at
     * the same @Version; the second commit then fails with an optimistic-lock error.
     * Each attempt is a fresh transaction (SettlementService is a separate proxied
     * bean), so retrying re-reads the latest balance and version.
     */
    private Transaction settleWithRetry(PaymentInstruction instruction, String packetHash,
                                        String bridgeNodeId, int hopCount, String shortHash)
            throws InterruptedException {
        for (int attempt = 1; ; attempt++) {
            try {
                return settlement.settle(instruction, packetHash, bridgeNodeId, hopCount);
            } catch (RuntimeException e) {
                if (!isOptimisticLockConflict(e) || attempt >= MAX_SETTLE_ATTEMPTS) throw e;
                log.info("Packet {} hit a concurrent update on attempt {}; retrying", shortHash, attempt);
                // Small randomised backoff so competing payments stop colliding.
                Thread.sleep(ThreadLocalRandom.current().nextLong(10, 40) * attempt);
            }
        }
    }

    private static boolean isOptimisticLockConflict(Throwable e) {
        for (Throwable t = e; t != null; t = t.getCause()) {
            if (t instanceof OptimisticLockingFailureException
                    || t instanceof jakarta.persistence.OptimisticLockException
                    || t instanceof org.hibernate.StaleStateException) {
                return true;
            }
            if (t.getCause() == t) break;
        }
        return false;
    }

    public record IngestResult(String outcome, String packetHash, String reason, Long transactionId) {
        public static IngestResult settled(String hash, Transaction tx) {
            return new IngestResult("SETTLED", hash, null, tx.getId());
        }

        public static IngestResult duplicate(String hash) {
            return new IngestResult("DUPLICATE_DROPPED", hash, null, null);
        }

        public static IngestResult invalid(String hash, String reason) {
            return new IngestResult("INVALID", hash, reason, null);
        }
    }
}
