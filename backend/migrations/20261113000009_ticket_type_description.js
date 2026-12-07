// 009 — optional ticket-type description (Stage 8, approved 2026-11-13).
// Adds one nullable column; existing rows get NULL. No triggers, views or grants change.

export async function up(knex) {
  await knex.raw(`
    ALTER TABLE ticket_types
      ADD COLUMN description text
      CONSTRAINT ticket_types_description_check
      CHECK (description IS NULL OR length(btrim(description)) BETWEEN 1 AND 500);
  `);
}

export async function down(knex) {
  await knex.raw(`
    ALTER TABLE ticket_types DROP COLUMN description;
  `);
}
