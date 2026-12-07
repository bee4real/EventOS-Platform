// 008 — fix the users.phone CHECK constraint created by migration 001.
//
// Defect: knex.raw() treats every unescaped "?" as a positional binding. In 001 the "?" of
// '^\+?[0-9]{9,15}$' was rewritten to "$1", so PostgreSQL stored
//   CHECK (phone ~ '^\+$1[0-9]{9,15}$')
// which (with an end-of-string anchor in the middle) rejects every non-NULL phone number.
// Migration 001 is not edited (it is already applied); this migration replaces the
// constraint with the intended rule: an optional leading "+", then 9–15 digits.
//
// In knex.raw SQL, "\\?" in this JavaScript source reaches Knex as "\?", which Knex turns
// into a literal "?" instead of a binding.

const INTENDED = String.raw`^\+\?[0-9]{9,15}$`; // Knex outputs: ^\+?[0-9]{9,15}$
const DEFECTIVE = String.raw`^\+$1[0-9]{9,15}$`; // exactly what 001 left in the database

export async function up(knex) {
  await knex.raw(`
    ALTER TABLE users DROP CONSTRAINT users_phone_check;
    ALTER TABLE users ADD CONSTRAINT users_phone_check CHECK (phone ~ '${INTENDED}');
  `);
}

// Restores 001's constraint definition exactly. It is added NOT VALID: the defective rule
// rejects every non-NULL phone, so validating it against existing rows would make rollback
// impossible as soon as any user has a phone number (no data is changed or removed).
export async function down(knex) {
  await knex.raw(`
    ALTER TABLE users DROP CONSTRAINT users_phone_check;
    ALTER TABLE users ADD CONSTRAINT users_phone_check CHECK (phone ~ '${DEFECTIVE}') NOT VALID;
  `);
}
