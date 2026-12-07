// 014 — demo-feedback phase 1: organiser public profiles, follows, uploaded images, event
// images, venue geography, event categories and the public remaining-capacity setting.
// See docs/academic/DEVELOPMENT-DECISIONS-AND-TOOLS.md §8 (FB-01, FB-02, FB-03, FB-05, FB-20).
//
// Images (FB-01, FB-02) are decoded, resized and re-encoded to WebP by the backend (sharp),
// which also drops all metadata (EXIF location included), and are stored here rather than on
// disk: Render's free filesystem is wiped on every restart and no free object storage is in
// the approved stack. Uploaded images therefore never enter the Git repository.

const ANALYTICS_ROLE = 'eventos_analytics_ro';

export const EVENT_CATEGORIES = [
  'live_music',
  'food_drink',
  'educational',
  'entertainment',
  'arts_culture',
  'sports_fitness',
  'business_networking',
  'community',
  'nightlife',
  'other',
];

export async function up(knex) {
  const categories = EVENT_CATEGORIES.map((c) => `'${c}'`).join(', ');
  await knex.raw(`
    CREATE TABLE media (
      id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      owner_id     uuid NOT NULL REFERENCES users (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      purpose      text NOT NULL CHECK (purpose IN ('avatar', 'cover', 'event')),
      content_type text NOT NULL CHECK (content_type = 'image/webp'),
      width        integer NOT NULL CHECK (width BETWEEN 1 AND 4096),
      height       integer NOT NULL CHECK (height BETWEEN 1 AND 4096),
      data         bytea NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 1500000),
      thumb        bytea NOT NULL CHECK (octet_length(thumb) BETWEEN 1 AND 400000),
      created_at   timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX media_owner_idx ON media (owner_id);
    CREATE TRIGGER media_forbid_update BEFORE UPDATE ON media
      FOR EACH ROW EXECUTE FUNCTION forbid_update();

    -- FB-01: an organiser's public profile. Created on first save; until then the public page
    -- shows the account's name only.
    CREATE TABLE organiser_profiles (
      organiser_id    uuid PRIMARY KEY,
      organiser_role  text NOT NULL DEFAULT 'organiser' CHECK (organiser_role = 'organiser'),
      display_name    text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 120),
      bio             text CHECK (length(bio) <= 2000),
      contact_email   text CHECK (length(contact_email) <= 254 AND position('@' IN contact_email) > 1),
      contact_phone   text CHECK (contact_phone ~ '^[+]{0,1}[0-9]{9,15}$'),
      website_url     text CHECK (length(website_url) <= 300 AND website_url ~ '^https://'),
      social_links    jsonb NOT NULL DEFAULT '{}'::jsonb
                      CHECK (jsonb_typeof(social_links) = 'object' AND octet_length(social_links::text) <= 3000),
      avatar_media_id uuid UNIQUE REFERENCES media (id) ON UPDATE RESTRICT ON DELETE SET NULL,
      cover_media_id  uuid UNIQUE REFERENCES media (id) ON UPDATE RESTRICT ON DELETE SET NULL,
      created_at      timestamptz NOT NULL DEFAULT now(),
      updated_at      timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT organiser_profiles_organiser_fk FOREIGN KEY (organiser_id, organiser_role)
        REFERENCES users (id, role) ON UPDATE RESTRICT ON DELETE RESTRICT
    );
    CREATE TRIGGER organiser_profiles_set_updated_at BEFORE UPDATE ON organiser_profiles
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    CREATE TABLE organiser_follows (
      attendee_id    uuid NOT NULL,
      attendee_role  text NOT NULL DEFAULT 'attendee' CHECK (attendee_role = 'attendee'),
      organiser_id   uuid NOT NULL,
      organiser_role text NOT NULL DEFAULT 'organiser' CHECK (organiser_role = 'organiser'),
      created_at     timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (attendee_id, organiser_id),
      CONSTRAINT organiser_follows_attendee_fk FOREIGN KEY (attendee_id, attendee_role)
        REFERENCES users (id, role) ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT organiser_follows_organiser_fk FOREIGN KEY (organiser_id, organiser_role)
        REFERENCES users (id, role) ON UPDATE RESTRICT ON DELETE RESTRICT
    );
    CREATE INDEX organiser_follows_organiser_idx ON organiser_follows (organiser_id);

    -- FB-02: an event's photographs; exactly one may be the main image.
    CREATE TABLE event_images (
      id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      event_id   uuid NOT NULL REFERENCES events (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      media_id   uuid NOT NULL UNIQUE REFERENCES media (id) ON UPDATE RESTRICT ON DELETE CASCADE,
      is_main    boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX event_images_event_idx ON event_images (event_id, created_at);
    CREATE UNIQUE INDEX event_images_one_main_key ON event_images (event_id) WHERE is_main;

    CREATE FUNCTION event_images_limit() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      PERFORM 1 FROM events WHERE id = NEW.event_id FOR UPDATE;
      IF (SELECT count(*) FROM event_images WHERE event_id = NEW.event_id) >= 8 THEN
        RAISE EXCEPTION 'An event can have at most 8 images' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER event_images_limit BEFORE INSERT ON event_images
      FOR EACH ROW EXECUTE FUNCTION event_images_limit();

    -- FB-03: the venue picked from OpenStreetMap search (or typed manually: no coordinates).
    -- FB-05: whether the public page shows the remaining number of tickets.
    ALTER TABLE events
      ADD COLUMN venue_address text CHECK (length(venue_address) <= 300),
      ADD COLUMN venue_lat numeric(9, 6) CHECK (venue_lat BETWEEN -90 AND 90),
      ADD COLUMN venue_lon numeric(9, 6) CHECK (venue_lon BETWEEN -180 AND 180),
      ADD COLUMN venue_osm_ref text CHECK (venue_osm_ref ~ '^[NWR][0-9]{1,15}$'),
      ADD COLUMN show_remaining boolean NOT NULL DEFAULT false,
      ADD CONSTRAINT events_venue_coordinates CHECK ((venue_lat IS NULL) = (venue_lon IS NULL));

    -- FB-20: up to three categories per event.
    CREATE TABLE event_categories (
      event_id uuid NOT NULL REFERENCES events (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      category text NOT NULL CHECK (category IN (${categories})),
      PRIMARY KEY (event_id, category)
    );
    CREATE INDEX event_categories_category_idx ON event_categories (category);

    CREATE FUNCTION event_categories_limit() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      PERFORM 1 FROM events WHERE id = NEW.event_id FOR UPDATE;
      IF (SELECT count(*) FROM event_categories WHERE event_id = NEW.event_id) >= 3 THEN
        RAISE EXCEPTION 'An event can have at most 3 categories' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER event_categories_limit BEFORE INSERT ON event_categories
      FOR EACH ROW EXECUTE FUNCTION event_categories_limit();

    CREATE INDEX events_title_lower_idx ON events (lower(title));

    REVOKE ALL ON media, organiser_profiles, organiser_follows, event_images, event_categories FROM PUBLIC;
  `);
  // Categories are descriptive event attributes; the analytics role may read them. Images,
  // profiles and follows are not analytics data.
  await knex.raw(`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ANALYTICS_ROLE}') THEN
        REVOKE ALL ON media, organiser_profiles, organiser_follows, event_images FROM ${ANALYTICS_ROLE};
      END IF;
    END $$;
  `);
}

export async function down(knex) {
  await knex.raw(`
    DROP INDEX events_title_lower_idx;
    DROP TABLE event_categories;
    DROP FUNCTION event_categories_limit();
    ALTER TABLE events
      DROP CONSTRAINT events_venue_coordinates,
      DROP COLUMN show_remaining,
      DROP COLUMN venue_osm_ref,
      DROP COLUMN venue_lon,
      DROP COLUMN venue_lat,
      DROP COLUMN venue_address;
    DROP TABLE event_images;
    DROP FUNCTION event_images_limit();
    DROP TABLE organiser_follows;
    DROP TABLE organiser_profiles;
    DROP TABLE media;
  `);
}
