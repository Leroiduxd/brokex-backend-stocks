import pino from "pino";

export function createLogger(level = process.env.LOG_LEVEL || "info") {
  return pino({
    level,
    base: { service: "brokex-v1-backend" },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: [
        "KEEPER_SIGNER_PRIVATE_KEY",
        "CDP_API_KEY_SECRET",
        "CDP_PAYMASTER_URL",
        "CDP_BUNDLER_URL",
        "AI_PROVIDER_API_KEY",
        "NEWS_SEARCH_PROVIDER_API_KEY",
        "*.privateKey",
        "*.apiKeySecret",
        "*.paymasterUrl",
      ],
      censor: "[REDACTED]",
    },
  });
}

export type Logger = ReturnType<typeof createLogger>;
