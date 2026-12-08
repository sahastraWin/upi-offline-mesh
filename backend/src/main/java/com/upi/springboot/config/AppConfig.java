package com.upi.springboot.config;

import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableScheduling;

/** Enables @Scheduled (used by IdempotencyService to evict expired entries). */
@Configuration
@EnableScheduling
public class AppConfig {
}
