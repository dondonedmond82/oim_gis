-- Applied at every start, so installations created before this feature get the tables too. Must stay repeatable.
CREATE SEQUENCE IF NOT EXISTS lot_number;

CREATE TABLE IF NOT EXISTS lot (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id   uuid NOT NULL REFERENCES project,
    lot_code     text NOT NULL UNIQUE,
    status       text NOT NULL CHECK (status IN ('draft', 'blocked', 'checked', 'rejected', 'validated', 'exported')),
    description  text NOT NULL,
    hs_code      text NOT NULL,
    origin       text NOT NULL,
    destination  text NOT NULL,
    exporter     text NOT NULL,
    buyer        text NOT NULL,
    harvest_from date NOT NULL,
    harvest_to   date NOT NULL CHECK (harvest_to >= harvest_from),
    legal_ref    text NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    CHECK (origin <> destination)
);
CREATE INDEX IF NOT EXISTS lot_project_idx ON lot (project_id);

-- The lot's own reference in the file it was imported from. Unique, so that a file cannot be imported twice.
ALTER TABLE lot ADD COLUMN IF NOT EXISTS file_ref text NOT NULL DEFAULT '';
CREATE UNIQUE INDEX IF NOT EXISTS lot_file_ref_idx ON lot (project_id, file_ref) WHERE file_ref <> '';

CREATE TABLE IF NOT EXISTS lot_plot (
    lot_id      uuid NOT NULL REFERENCES lot,
    plot_id     uuid NOT NULL REFERENCES plot,
    quantity_kg numeric(14, 2) NOT NULL CHECK (quantity_kg > 0),
    PRIMARY KEY (lot_id, plot_id)
);
CREATE INDEX IF NOT EXISTS lot_plot_plot_idx ON lot_plot (plot_id);

-- The history of a lot. Each line carries a fingerprint (SHA-256) of itself and of the line before.
CREATE TABLE IF NOT EXISTS lot_event (
    lot_id    uuid NOT NULL REFERENCES lot,
    seq       int  NOT NULL,
    step      text NOT NULL,
    status    text NOT NULL,
    actor     text NOT NULL,
    note      text NOT NULL,
    data      text NOT NULL,
    at        text NOT NULL,
    prev_hash text NOT NULL,
    hash      text NOT NULL,
    PRIMARY KEY (lot_id, seq)
);

CREATE OR REPLACE FUNCTION lot_event_is_final() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'The history of a lot cannot be changed or deleted';
END $$;

CREATE OR REPLACE TRIGGER lot_event_is_final BEFORE UPDATE OR DELETE ON lot_event
    FOR EACH ROW EXECUTE FUNCTION lot_event_is_final();
