package com.upi.springboot.model;

import lombok.AllArgsConstructor;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.math.BigDecimal;

/**
 * The decrypted payment instruction.
 *  - nonce:    UUID unique per payment, so two legit identical payments get different ciphertexts
 *  - signedAt: lets the server reject stale packets (replay protection)
 *  - pinHash:  recorded for realism; a real bank would verify it
 *
 * NOTE: field ORDER matters, because @AllArgsConstructor builds the constructor in this order.
 */
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
public class PaymentInstruction {

    private String senderVpa;
    private String receiverVpa;
    private BigDecimal amount;
    private String pinHash;
    private String nonce;
    private Long signedAt; // epoch millis
}
