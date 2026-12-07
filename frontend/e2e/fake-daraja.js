// A local stand-in for Safaricom Daraja, used ONLY by the end-to-end tests (Stage 10).
// It never contacts Safaricom. It accepts STK pushes, then (like M-Pesa) calls the
// callback URL after a short delay, and answers STK Query for the requests it issued.
// Phone numbers ending in 999 simulate the customer cancelling (ResultCode 1032).
import { randomUUID } from 'node:crypto';
import http from 'node:http';

const PORT = Number(process.env.FAKE_DARAJA_PORT ?? 3200);
const CALLBACK_DELAY_MS = 1500;
const requests = new Map(); // checkoutRequestId -> { resultCode | null }

const readJson = (req) =>
  new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      try {
        resolve(JSON.parse(raw || '{}'));
      } catch {
        resolve({});
      }
    });
  });

const reply = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (pathname === '/health') return reply(res, 200, { ok: true });
  if (pathname === '/oauth/v1/generate') {
    return reply(res, 200, { access_token: 'fake-e2e-token', expires_in: '3599' });
  }
  if (pathname === '/mpesa/stkpush/v1/processrequest') {
    const body = await readJson(req);
    const ids = {
      MerchantRequestID: `fake-m-${randomUUID()}`,
      CheckoutRequestID: `ws_CO_fake_${randomUUID().replace(/-/g, '')}`,
    };
    const resultCode = String(body.PhoneNumber).endsWith('999') ? 1032 : 0;
    requests.set(ids.CheckoutRequestID, { resultCode: null });
    setTimeout(async () => {
      requests.set(ids.CheckoutRequestID, { resultCode });
      const metadata =
        resultCode === 0
          ? {
              CallbackMetadata: {
                Item: [
                  { Name: 'Amount', Value: body.Amount },
                  {
                    Name: 'MpesaReceiptNumber',
                    Value: `TF${randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}`,
                  },
                  { Name: 'PhoneNumber', Value: Number(body.PhoneNumber) },
                ],
              },
            }
          : {};
      await fetch(body.CallBackURL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          Body: {
            stkCallback: { ...ids, ResultCode: resultCode, ResultDesc: 'fake', ...metadata },
          },
        }),
      }).catch(() => {});
    }, CALLBACK_DELAY_MS);
    return reply(res, 200, { ...ids, ResponseCode: '0', ResponseDescription: 'Accepted' });
  }
  if (pathname === '/mpesa/stkpushquery/v1/query') {
    const body = await readJson(req);
    const known = requests.get(body.CheckoutRequestID);
    if (!known || known.resultCode === null) {
      return reply(res, 500, {
        errorCode: '500.001.1001',
        errorMessage: 'The transaction is being processed',
      });
    }
    return reply(res, 200, {
      ResponseCode: '0',
      CheckoutRequestID: body.CheckoutRequestID,
      ResultCode: String(known.resultCode),
      ResultDesc:
        known.resultCode === 0
          ? 'The service request is processed successfully.'
          : 'Request cancelled by user',
    });
  }
  return reply(res, 404, { errorCode: 'not_found' });
});

server.listen(PORT, '127.0.0.1');
