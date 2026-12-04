import type {
  KnotriReceipt,
  KnotriReceiptHistory,
  KnotriReceiptPublicKey,
  KnotriReceiptVerification,
} from "@rakazo/contracts";
import type { KnotriReceipts } from "./receipts.js";

/**
 * The receipt surface, in one object.
 *
 * These calls share one property a caller should not have to remember: they only ever read or
 * extend a document, and none of them changes what a task is doing. Keeping them together is what
 * lets the service hand them over as-is while the modules behind them grow a second seal.
 */
export function createReceiptPort(receipts: KnotriReceipts) {
  return {
    async getReceipt(
      actor: { spaceId: string },
      input: { taskId: string },
    ): Promise<KnotriReceipt> {
      return receipts.get(actor.spaceId, input.taskId);
    },

    /** Every seal of this task's receipt, newest first, plus any delegate that landed late. */
    async receiptHistory(
      actor: { spaceId: string },
      input: { taskId: string },
    ): Promise<KnotriReceiptHistory> {
      return receipts.history(actor.spaceId, input.taskId);
    },

    async verifyReceipt(
      actor: { spaceId: string },
      input: { receiptId: string },
    ): Promise<KnotriReceiptVerification> {
      return receipts.verify(actor.spaceId, input.receiptId);
    },

    /**
     * Checks a document the caller holds. The actor is not used: nothing here is read from our
     * tables, which is the whole promise of an offline check.
     */
    async verifyOffline(
      _actor: { spaceId: string },
      input: { receipt: unknown },
    ): Promise<KnotriReceiptVerification> {
      return receipts.verifyOffline(input.receipt);
    },

    /** The verify key, published. It cannot sign anything, so there is nothing to protect. */
    publicKey(): KnotriReceiptPublicKey {
      return receipts.publicKey();
    },

    async exportReceipt(actor: { spaceId: string }, input: { taskId: string }): Promise<unknown> {
      return receipts.export(actor.spaceId, input.taskId);
    },

    /** Seals the task's receipt again, folding in delegates that finished after the first seal. */
    async resealReceipt(
      actor: { userId: string; spaceId: string },
      input: { taskId: string; reason: string },
    ): Promise<KnotriReceipt> {
      return receipts.reseal(actor, input);
    },
  };
}

export type KnotriReceiptPort = ReturnType<typeof createReceiptPort>;
