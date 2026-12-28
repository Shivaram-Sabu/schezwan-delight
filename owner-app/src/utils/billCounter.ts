import { doc, runTransaction, updateDoc } from 'firebase/firestore';
import { db } from '../../firebaseConfig';
import { getDayKey, OrderRecord, parseOrderDate } from './salesUtils';

export interface BillAssignmentResult {
  billNumber: number;
  billDate: string;
  assigned: boolean;
}

const toPositiveInt = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.floor(parsed);
};

/**
 * Atomically assigns a daily-resetting sequential bill number (`counters/bill_YYYY-MM-DD`)
 * to an order if it does not already have one.
 *
 * Uses the order's own date (falling back to today) so reprinting an older order never steals
 * a bill number from today's sequence.
 */
export const assignBillNumberIfMissing = async (
  order: OrderRecord,
  options?: { markCompleted?: boolean }
): Promise<BillAssignmentResult> => {
  const markCompleted = Boolean(options?.markCompleted);
  const dayKey = getDayKey(parseOrderDate(order) ?? new Date());
  const orderRef = doc(db, 'orders', order.id);

  // Fast path: order already has a valid bill_number — never touch the counter
  const knownBillNo = toPositiveInt(order.bill_number);
  if (knownBillNo !== null) {
    if (markCompleted) {
      await updateDoc(orderRef, { status: 'COMPLETED' });
    }
    return {
      billNumber: knownBillNo,
      billDate: typeof order.bill_date === 'string' && order.bill_date ? order.bill_date : dayKey,
      assigned: false,
    };
  }

  const counterRef = doc(db, 'counters', `bill_${dayKey}`);

  return runTransaction(db, async (tx) => {
    // Firestore rule: perform ALL reads before ANY writes
    const orderSnap = await tx.get(orderRef);
    const counterSnap = await tx.get(counterRef);

    if (!orderSnap.exists()) {
      throw new Error('Order document was not found.');
    }

    const freshData = orderSnap.data();
    const existingBillNo = toPositiveInt(freshData?.bill_number);
    if (existingBillNo !== null) {
      if (markCompleted) {
        tx.update(orderRef, { status: 'COMPLETED' });
      }
      return {
        billNumber: existingBillNo,
        billDate: typeof freshData?.bill_date === 'string' && freshData.bill_date ? freshData.bill_date : dayKey,
        assigned: false,
      };
    }

    const rawSeq = counterSnap.exists() ? toPositiveInt(counterSnap.data()?.seq) : null;
    const nextSeq = (rawSeq ?? 0) + 1;

    tx.set(
      counterRef,
      {
        seq: nextSeq,
        date: dayKey,
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );

    tx.update(
      orderRef,
      markCompleted
        ? { bill_number: nextSeq, bill_date: dayKey, status: 'COMPLETED' }
        : { bill_number: nextSeq, bill_date: dayKey }
    );

    return {
      billNumber: nextSeq,
      billDate: dayKey,
      assigned: true,
    };
  });
};
