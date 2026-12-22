CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE IF NOT EXISTS project (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name       text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
    commodity  text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS plot (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL REFERENCES project ON DELETE CASCADE,
    plot_code  text NOT NULL,
    attributes jsonb NOT NULL DEFAULT '{}',
    geom       geometry(Geometry, 4326) NOT NULL,
    area_ha    double precision NOT NULL,
    issues     jsonb NOT NULL DEFAULT '[]',
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (project_id, plot_code)
);
CREATE INDEX IF NOT EXISTS plot_geom_idx ON plot USING gist (geom);

-- One row per monitoring cycle. Old cycles are kept, so results can be compared over time.
CREATE TABLE IF NOT EXISTS run (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id  uuid NOT NULL REFERENCES project ON DELETE CASCADE,
    cycle       int  NOT NULL,
    status      text NOT NULL CHECK (status IN ('submitting', 'running', 'completed', 'failed')),
    mode        text CHECK (mode IN ('demo', 'whisp')),
    token       text,
    plot_count  int,
    message     text,
    created_at  timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz,
    UNIQUE (project_id, cycle)
);
-- At most one analysis in progress per project.
CREATE UNIQUE INDEX IF NOT EXISTS run_one_active ON run (project_id) WHERE status IN ('submitting', 'running');

CREATE TABLE IF NOT EXISTS plot_result (
    run_id      uuid NOT NULL REFERENCES run ON DELETE CASCADE,
    plot_id     uuid NOT NULL REFERENCES plot ON DELETE CASCADE,
    risk_pcrop  text,
    risk_acrop  text,
    risk_timber text,
    indicators  jsonb NOT NULL DEFAULT '{}',
    raw         jsonb NOT NULL DEFAULT '{}',
    PRIMARY KEY (run_id, plot_id)
);

-- What a person concluded from imagery or a field visit.
CREATE TABLE IF NOT EXISTS review (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    plot_id     uuid NOT NULL REFERENCES plot ON DELETE CASCADE,
    run_id      uuid NOT NULL REFERENCES run ON DELETE CASCADE,
    decision    text NOT NULL CHECK (decision IN ('forest_loss', 'no_forest_loss', 'unclear')),
    interpreter text NOT NULL CHECK (length(trim(interpreter)) BETWEEN 1 AND 120),
    note        text NOT NULL DEFAULT '',
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS review_plot_idx ON review (plot_id, created_at DESC);
