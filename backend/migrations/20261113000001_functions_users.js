// 001 — shared trigger functions and the users table.
// See docs/analysis/DECISIONS.md (DB-01–DB-14, ACC-01–ACC-05).

export async function up(knex) {
  await knex.raw(`
    -- Functions created by this role are not executable by PUBLIC unless granted explicitly.
    -- (An IN SCHEMA default cannot remove PostgreSQL's built-in PUBLIC EXECUTE default; only
    -- the database-wide form for the creating role can, so that form is used.)
    ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

    CREATE FUNCTION set_updated_at() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      NEW.updated_at := now();
      RETURN NEW;
    END $$;

    -- Audit records are never deleted (DB-14).
    CREATE FUNCTION forbid_delete() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      RAISE EXCEPTION '% records cannot be deleted', TG_TABLE_NAME
        USING ERRCODE = 'restrict_violation';
    END $$;

    CREATE FUNCTION forbid_truncate() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      RAISE EXCEPTION '% cannot be truncated', TG_TABLE_NAME
        USING ERRCODE = 'restrict_violation';
    END $$;

    -- Append-only tables also refuse updates (DB-14).
    CREATE FUNCTION forbid_update() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      RAISE EXCEPTION '% records are append-only', TG_TABLE_NAME
        USING ERRCODE = 'restrict_violation';
    END $$;

    CREATE TABLE users (
      id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email         text NOT NULL
                    CHECK (email = btrim(email) AND length(email) BETWEEN 3 AND 254
                           AND position('@' IN email) > 1),
      full_name     text NOT NULL CHECK (length(btrim(full_name)) BETWEEN 1 AND 120),
      phone         text CHECK (phone ~ '^\\+?[0-9]{9,15}$'),
      password_hash text NOT NULL CHECK (length(password_hash) > 0),
      role          text NOT NULL CHECK (role IN ('organiser', 'gate_staff', 'attendee')),
      is_active     boolean NOT NULL DEFAULT true,
      created_at    timestamptz NOT NULL DEFAULT now(),
      updated_at    timestamptz NOT NULL DEFAULT now(),
      -- Lets other tables require a specific role through a foreign key (DB-12).
      CONSTRAINT users_id_role_key UNIQUE (id, role)
    );

    CREATE UNIQUE INDEX users_email_lower_key ON users (lower(email));

    CREATE TRIGGER users_set_updated_at BEFORE UPDATE ON users
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();
  `);
}

export async function down(knex) {
  await knex.raw(`
    DROP TABLE users;
    DROP FUNCTION forbid_update();
    DROP FUNCTION forbid_truncate();
    DROP FUNCTION forbid_delete();
    DROP FUNCTION set_updated_at();
    ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO PUBLIC;
  `);
}
