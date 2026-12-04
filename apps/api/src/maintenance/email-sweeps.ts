import type { TransactionalEmailProvider } from "@rakazo/adapter-kit";
import { emailCopyAvailable } from "@rakazo/auth";
import type { PrismaClient } from "@rakazo/db";
import type { BillingService } from "../billing/billing.js";
import { homeRetentionSweep } from "../computers/home-retention.js";
import { emailErrorLogger } from "../email/email.js";
import { sendReferralEmails } from "../email/referral-email.js";
import { startHourlySweep } from "../http/hourly-sweep.js";

/**
 * The two hourly emails a Space receives: referral rewards, and the notice that a saved home is
 * about to be removed. Both are optional — a deployment without email or billing runs neither —
 * and both are live in every API instance, so each pass claims its own work.
 *
 * They live together because they are one switch in practice: turning email on for a deployment
 * turns on both, and a stop has to end both.
 */
export function startEmailSweeps(options: {
  prisma: PrismaClient;
  email: TransactionalEmailProvider | undefined;
  billing: BillingService | undefined;
  /** True when this deployment keeps saved homes in objects, which is what has a retention rule. */
  savedHomeRetention: boolean;
  appUrl: string;
  origin: string;
  secret: string;
}): { stop: () => Promise<void> } {
  const { prisma, email, billing } = options;
  const onEmailError = emailErrorLogger("transactional email delivery failed");

  const stopReferralEmails =
    email && billing?.referralsEnabled && emailCopyAvailable("referral")
      ? startHourlySweep(
          sendReferralEmails({
            prisma,
            email,
            appUrl: options.appUrl,
            origin: options.origin,
            secret: options.secret,
            onError: onEmailError,
          }),
          onEmailError,
        )
      : undefined;

  // Self-hosted deployments without billing keep every saved home.
  const onRetentionError = emailErrorLogger("saved home retention failed");
  const stopHomeRetention =
    email && billing && options.savedHomeRetention
      ? startHourlySweep(
          homeRetentionSweep({
            prisma,
            email,
            appUrl: options.appUrl,
            syncBilling: (customerId) => billing.sync(customerId),
            onError: onRetentionError,
          }),
          onRetentionError,
        )
      : undefined;

  return {
    stop: async () => {
      await stopReferralEmails?.();
      await stopHomeRetention?.();
    },
  };
}
