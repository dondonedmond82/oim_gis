-- Applied at every start. Must stay repeatable.
CREATE TABLE IF NOT EXISTS app_user (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    username      text NOT NULL UNIQUE CHECK (username ~ '^[a-z0-9][a-z0-9._-]{2,39}$'),
    full_name     text NOT NULL,
    password_hash text NOT NULL,
    permissions   text[] NOT NULL DEFAULT '{}',
    active        boolean NOT NULL DEFAULT true,
    must_change   boolean NOT NULL DEFAULT true,
    created_at    timestamptz NOT NULL DEFAULT now(),
    last_login    timestamptz
);

-- Only a fingerprint of the session key is stored: a copy of the database does not open any session.
CREATE TABLE IF NOT EXISTS app_session (
    token_hash text PRIMARY KEY,
    user_id    uuid NOT NULL REFERENCES app_user ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS activity (
    id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    at       timestamptz NOT NULL DEFAULT now(),
    username text NOT NULL,
    action   text NOT NULL,
    detail   text NOT NULL
);
CREATE INDEX IF NOT EXISTS activity_at_idx ON activity (at DESC);
