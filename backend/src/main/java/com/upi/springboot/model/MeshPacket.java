package com.upi.springboot.model;

import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/**
 * Over-the-wire format that hops from phone to phone.
 * Intermediates can read packetId, ttl, createdAt (needed for routing/dedup)
 * but CANNOT read `ciphertext`, which is encrypted with the server's public key.
 *
 * A malicious intermediate could rewrite packetId or createdAt, which is why the
 * server uses the hash of the ciphertext (not packetId) as the idempotency key.
 */
@Getter
@Setter
@NoArgsConstructor
public class MeshPacket {

    @NotBlank
    private String packetId; // UUID, used by intermediates for gossip dedup

    @Min(0)
    private int ttl; // Hops remaining

    @NotNull
    private Long createdAt; // epoch millis

    @NotBlank
    private String ciphertext; // base64(RSA-encrypted AES key + IV + AES-GCM ciphertext)
}
