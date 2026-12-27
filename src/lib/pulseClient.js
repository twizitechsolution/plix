const crypto = require('node:crypto');

const PULSE_TIMEOUT_MS = 5000;

/**
 * Normalize phone numbers (e.g., 10-digit Indian numbers) to E.164 format (+91XXXXXXXXXX).
 */
function normalizePulsePhone(phone) {
  const raw = String(phone || '').trim();
  if (!raw) return '';
  const cleaned = raw.replace(/[^\d+]/g, '');
  if (/^\+[1-9]\d{7,14}$/.test(cleaned)) return cleaned;
  const digits = cleaned.replace(/\D/g, '');
  if (/^[6-9]\d{9}$/.test(digits)) return `+91${digits}`;
  if (/^0[6-9]\d{9}$/.test(digits)) return `+91${digits.slice(1)}`;
  if (/^91[6-9]\d{9}$/.test(digits)) return `+${digits}`;
  if (/^\d{10}$/.test(digits)) return `+91${digits}`;
  return digits ? `+${digits}` : raw;
}

/**
 * Send a signed HMAC-SHA256 event to Pulse WhatsApp.
 * Never throws or blocks caller checkout/webhook flows.
 */
async function sendPulseEvent(path, payload) {
  if (process.env.PULSE_ENABLED !== 'true') {
    return { ok: false, skipped: true, reason: 'PULSE_ENABLED is not true' };
  }

  const baseUrl = String(process.env.PULSE_BASE_URL || '').trim().replace(/\/+$/, '');
  const apiKey = String(process.env.PULSE_API_KEY || '').trim();
  const secret = String(process.env.PULSE_WEBHOOK_SECRET || '').trim();

  if (!baseUrl || !apiKey || !secret) {
    return { ok: false, skipped: true, reason: 'Missing Pulse environment configuration' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PULSE_TIMEOUT_MS);

  try {
    const rawBody = JSON.stringify(payload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = crypto
      .createHmac('sha256', secret)
      .update(`${timestamp}.${rawBody}`)
      .digest('hex');

    const res = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': apiKey,
        'X-Timestamp': timestamp,
        'X-Signature': signature,
      },
      body: rawBody,
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.warn(`[PulseClient] Warning: ${path} responded ${res.status}: ${errText.slice(0, 200)}`);
      return { ok: false, status: res.status };
    }

    const data = await res.json().catch(() => ({}));
    return { ok: true, status: res.status, data };
  } catch (err) {
    console.warn(`[PulseClient] Warning: ${path} failed: ${err?.message || err}`);
    return { ok: false, error: err?.message || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Track a pending recharge/checkout in Pulse WhatsApp.
 */
async function trackPendingCheckout({
  orderId,
  customerName,
  phone,
  email = '',
  planName,
  amount,
  currency = 'INR',
  recoveryUrl,
  whatsappConsent = true,
}) {
  const numericAmount = Number(amount) || 0;
  const normalizedPhone = normalizePulsePhone(phone);
  if (!/^\+91[6-9]\d{9}$/.test(normalizedPhone) && !/^\+(?!91)[1-9]\d{7,14}$/.test(normalizedPhone)) {
    return { ok: false, skipped: true, reason: 'Invalid phone format for Pulse' };
  }
  return sendPulseEvent('/api/v1/ingest/cart', {
    externalCartId: String(orderId),
    customerName: String(customerName || ''),
    phone: normalizedPhone,
    email: String(email || ''),
    items: [
      {
        name: String(planName || 'PLIX Wallet Recharge'),
        quantity: 1,
        price: numericAmount,
      },
    ],
    cartTotal: numericAmount,
    currency: String(currency || 'INR'),
    recoveryUrl: String(recoveryUrl || ''),
    whatsappConsent: Boolean(whatsappConsent),
  });
}

/**
 * Mark an order complete in Pulse WhatsApp so pending follow-ups stop immediately.
 */
async function trackOrderCompleted({
  cartId,
  orderId,
  amount,
  currency = 'INR',
  phone,
}) {
  return sendPulseEvent('/api/v1/ingest/order-complete', {
    externalCartId: String(cartId || orderId),
    externalOrderId: String(orderId || cartId),
    orderTotal: Number(amount) || 0,
    currency: String(currency || 'INR'),
    phone: normalizePulsePhone(phone),
  });
}

module.exports = {
  normalizePulsePhone,
  sendPulseEvent,
  trackPendingCheckout,
  trackOrderCompleted,
};
