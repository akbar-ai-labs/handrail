// Fake back-office tools for the demo. They log instead of touching real systems.
const ORDERS = {
  "priya@example.com": [
    { id: "A-1042", item: "Standing desk", total: 32000, status: "delivered", deliveredOn: "2026-11-02" },
    { id: "A-1077", item: "Desk lamp", total: 4500, status: "in transit" },
  ],
};

export async function findOrders({ email }) {
  return ORDERS[email.toLowerCase()] ?? [];
}

export async function sendEmail({ to, subject, body }) {
  console.log(`[EMAIL SENT] to=${to} subject=${subject}\n${body}`);
  return { sent: true };
}

export async function issueRefund({ orderId, amount }) {
  console.log(`[REFUND ISSUED] order=${orderId} amount=${amount}`);
  return { refunded: true, orderId, amount };
}
