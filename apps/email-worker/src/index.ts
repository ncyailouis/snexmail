import { createDatabase } from "@mail/database";
import type { EmailWorkerEnv } from "./env";
import { consoleLogger } from "./logger";
import { createInboundRepository } from "./inbound/repository";
import { processInboundMessage } from "./inbound/store";

/**
 * Cloudflare Email Worker entry point.
 *
 * The handler is deliberately thin: it builds the D1-backed repository, runs
 * the pipeline, and turns a soft rejection into an SMTP rejection. Any thrown
 * error is left to propagate so Cloudflare retries the delivery instead of
 * silently accepting mail that was never stored.
 */
export default {
  async email(message, env, _ctx): Promise<void> {
    const repository = createInboundRepository(createDatabase(env.DB));

    try {
      const result = await processInboundMessage(
        { repository, bucket: env.MAIL_STORAGE, logger: consoleLogger },
        message,
      );

      if (result.status === "rejected") {
        message.setReject(result.reason);
      }
    } catch (error) {
      consoleLogger.error("inbound.unhandled", {
        to: message.to,
        from: message.from,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  },
} satisfies ExportedHandler<EmailWorkerEnv>;
