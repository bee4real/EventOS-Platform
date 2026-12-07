// Money is whole Kenyan shillings everywhere (DB-02).
const number = new Intl.NumberFormat('en-KE', { maximumFractionDigits: 0 });

export const formatKes = (amount) => `KES ${number.format(amount)}`;

export const formatPrice = (amount) => (amount === 0 ? 'Free' : formatKes(amount));

export const formatCount = (n) => number.format(n);
