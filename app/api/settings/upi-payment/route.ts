import { NextRequest } from 'next/server';
import { getSettingConfig, postSetting } from '@/server/backend/settingsRoute';

/** Only these keys may be written through this endpoint. */
const UPI_KEYS = ['UPI_PAYMENT_ID', 'UPI_PAYEE_NAME', 'UPI_PAYMENT_ENABLED'];

/** GET /api/settings/upi-payment */
export function GET() {
  return getSettingConfig('getUpiPaymentConfig');
}

/** POST /api/settings/upi-payment — { key, value } */
export function POST(req: NextRequest) {
  return postSetting(req, (body) => {
    if (!body.key || body.value === undefined || body.value === null) {
      return { error: 'Key and value are required' };
    }
    if (typeof body.key !== 'string' || !UPI_KEYS.includes(body.key)) {
      return { error: 'Invalid key for this endpoint' };
    }
    return { key: body.key };
  });
}
