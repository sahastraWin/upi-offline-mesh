package com.upi.springboot.service;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * In-memory idempotency cache (production: Redis SET NX EX).
 * claim(hash) returns true for the first caller and false for every later one,
 * atomically, even if 100 threads call it at the same instant.
 */
@Service
public class IdempotencyService {

    private final Map<String, Instant> seen = new ConcurrentHashMap<>();

    @Value("${upi.mesh.idempotency-ttl-seconds:86400}")
    private long ttlSeconds;

    public boolean claim(String packetHash) {
        Instant prev = seen.putIfAbsent(packetHash, Instant.now());
        return prev == null;
    }

    /**
     * Undo a claim whose processing failed before anything was committed,
     * so the same packet can be delivered again and settle.
     */
    public void release(String packetHash) {
        seen.remove(packetHash);
    }

    public int size() {
        return seen.size();
    }

    /** Evict expired entries so the map doesn't grow forever. */
    @Scheduled(fixedDelay = 60_000)
    public void evictExpired() {
        Instant cutoff = Instant.now().minusSeconds(ttlSeconds);
        seen.entrySet().removeIf(e -> e.getValue().isBefore(cutoff));
    }

    /** Test/demo helper. */
    public void clear() {
        seen.clear();
    }
}
