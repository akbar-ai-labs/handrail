// The fake back office. It only console.logs: nothing real is sent or refunded.
const ORDERS = {
  "priya@example.com": [
    { id: "A-1042", item: "Standing desk", category: "furniture", total: 32000, status: "delivered", deliveredOn: "2026-11-02", returnRequestedOn: "2026-11-18" },
    { id: "A-1077", item: "Desk lamp", category: "home", total: 4500, status: "in transit" },
    { id: "A-1090", item: "Wireless headphones", category: "electronics", opened: true, total: 8000, status: "delivered", deliveredOn: "2026-11-10" },
  ],
};

export async function findOrders({ email }) {
  return ORDERS[email.toLowerCase()] ?? [];
}

// Demo only: make the next refund or email fail, to show honest failure and a clean retry.
const failNext = { refund: 0, email: 0 };
export function simulateFailure(kind) {
  if (!(kind in failNext)) throw new Error(`unknown kind ${kind}`);
  failNext[kind] += 1;
  return { ...failNext };
}

// A real back office should honour idempotency keys, so a retried call can't pay twice.
const seenKeys = new Map();

export async function sendEmail({ to, subject, body, meta, idempotencyKey }) {
  if (failNext.email > 0) {
    failNext.email -= 1;
    throw new Error("SMTP relay refused the message (simulated)");
  }
  if (idempotencyKey && seenKeys.has(idempotencyKey)) return seenKeys.get(idempotencyKey);
  console.log(`[EMAIL SENT] to=${to} subject=${subject} meta=${JSON.stringify(meta ?? {})}\n${body}`);
  const result = { sent: true };
  if (idempotencyKey) seenKeys.set(idempotencyKey, result);
  return result;
}

export async function issueRefund({ orderId, amount, idempotencyKey }) {
  if (failNext.refund > 0) {
    failNext.refund -= 1;
    throw new Error("Payments gateway timed out (simulated)");
  }
  if (idempotencyKey && seenKeys.has(idempotencyKey)) return seenKeys.get(idempotencyKey);
  console.log(`[REFUND ISSUED] order=${orderId} amount=${amount} key=${idempotencyKey ?? "-"}`);
  const result = { refunded: true, orderId, amount };
  if (idempotencyKey) seenKeys.set(idempotencyKey, result);
  return result;
}
