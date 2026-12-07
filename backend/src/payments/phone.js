// Kenyan mobile numbers for M-Pesa. Daraja expects 2547XXXXXXXX or 2541XXXXXXXX.

// Accepts 07XXXXXXXX, 01XXXXXXXX, +2547..., 2547..., +2541..., 2541... (spaces and dashes
// ignored). Returns the normalised 254XXXXXXXXX form, or null.
export function normaliseMpesaPhone(input) {
  if (typeof input !== 'string') return null;
  const compact = input.replace(/[\s-]/g, '');
  const match = /^(?:\+?254|0)([17]\d{8})$/.exec(compact);
  if (!match) return null;
  return `254${match[1]}`;
}

// For logs and organiser views: 254708374149 -> 2547****149. Never log full numbers.
export function maskPhone(phone) {
  if (typeof phone !== 'string' || phone.length < 7) return '****';
  return `${phone.slice(0, 4)}****${phone.slice(-3)}`;
}
