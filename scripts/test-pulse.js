require('dotenv').config();
const { trackPendingCheckout, trackOrderCompleted } = require('../src/lib/pulseClient');

async function main() {
  const baseUrl = String(process.env.PULSE_BASE_URL || 'https://pulsewhatsapp.tgdtuht.site').replace(/\/+$/, '');
  const testOrderId = `TEST_PLIX_${Date.now()}`;
  const testPhone = process.env.PULSE_TEST_PHONE || '919999999999';

  console.log('Pulse config:', {
    PULSE_ENABLED: process.env.PULSE_ENABLED,
    PULSE_BASE_URL: baseUrl,
    hasApiKey: Boolean(process.env.PULSE_API_KEY),
    hasSecret: Boolean(process.env.PULSE_WEBHOOK_SECRET),
  });

  console.log('\n1. Sending test pending checkout:', testOrderId);
  const cartRes = await trackPendingCheckout({
    orderId: testOrderId,
    customerName: 'PLIX Sandbox Test User',
    phone: testPhone,
    email: '',
    planName: 'PLIX Wallet Recharge',
    amount: 1000,
    currency: 'INR',
    recoveryUrl: 'https://plix-lklnsgaklhme.shop/app/recharge',
    whatsappConsent: true,
  });
  console.log('Cart ingest result:', cartRes);

  console.log('\n2. Sending test order completion:', testOrderId);
  const completeRes = await trackOrderCompleted({
    cartId: testOrderId,
    orderId: testOrderId,
    amount: 1000,
    currency: 'INR',
    phone: testPhone,
  });
  console.log('Order complete result:', completeRes);
}

main().catch((err) => {
  console.error('Test script error:', err);
  process.exit(1);
});
