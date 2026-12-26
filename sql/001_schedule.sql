-- The HTTP service and the single-user playground run this same migration.
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE SCHEMA ramp;

CREATE TABLE ramp.gate (
    id integer PRIMARY KEY,
    equipment text NOT NULL CHECK (equipment IN ('dry', 'cold', 'wide'))
);
INSERT INTO ramp.gate VALUES (1,'dry'), (2,'dry'), (3,'dry'), (4,'cold'), (5,'cold'), (6,'wide');

CREATE TABLE ramp.slot (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    version integer NOT NULL DEFAULT 1,
    day date NOT NULL CHECK (day BETWEEN '2000-01-01' AND '2099-12-31'),
    gate integer NOT NULL REFERENCES ramp.gate,
    start integer NOT NULL CHECK (start >= 480 AND start < 1200 AND start % 15 = 0),
    minutes integer NOT NULL CHECK (minutes BETWEEN 30 AND 240 AND minutes % 15 = 0),
    span int4range GENERATED ALWAYS AS (int4range(start, start + minutes, '[)')) STORED,
    kind text NOT NULL CHECK (kind IN ('in', 'out', 'service')),
    cargo text NOT NULL CHECK (cargo IN ('dry', 'cold', 'wide')),
    carrier text NOT NULL CHECK (char_length(carrier) BETWEEN 1 AND 55 AND carrier !~ '[[:cntrl:]]'),
    plate text NOT NULL,
    cancelled boolean NOT NULL DEFAULT false,
    CHECK ((kind = 'service' AND plate = '') OR (kind <> 'service' AND plate ~ '^[A-Z0-9]{4,12}$')),
    CHECK (start + minutes <= 1200),
    CONSTRAINT gate_busy EXCLUDE USING gist (day WITH =, gate WITH =, span WITH &&)
        WHERE (NOT cancelled),
    CONSTRAINT truck_busy EXCLUDE USING gist (day WITH =, plate WITH =, span WITH &&)
        WHERE (NOT cancelled AND plate <> '')
);
CREATE INDEX slot_day ON ramp.slot(day, gate, start) WHERE NOT cancelled;

CREATE TABLE ramp.change (
    seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    at timestamptz NOT NULL DEFAULT clock_timestamp(),
    action text NOT NULL,
    old_day date,
    new_day date NOT NULL,
    before_data jsonb,
    after_data jsonb NOT NULL
);
CREATE INDEX change_new_day ON ramp.change(new_day, seq DESC);
CREATE INDEX change_old_day ON ramp.change(old_day, seq DESC);

CREATE FUNCTION ramp.plate(raw text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
    SELECT translate(regexp_replace(coalesce(raw,''), '[ -]', '', 'g'),
      'авекмнорстухАВЕКМНОРСТУХabcdefghijklmnopqrstuvwxyz',
      'ABEKMHOPCTYXABEKMHOPCTYXABCDEFGHIJKLMNOPQRSTUVWXYZ')
$$;

-- Standard loads can use any gate. Special loads require compatible equipment.
CREATE FUNCTION ramp.fits(equipment text, cargo text, kind text) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
    SELECT kind = 'service' OR cargo = 'dry' OR equipment = cargo
$$;

CREATE FUNCTION ramp.check_slot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (SELECT FROM ramp.gate g WHERE g.id = NEW.gate
                   AND ramp.fits(g.equipment, NEW.cargo, NEW.kind)) THEN
        RAISE EXCEPTION USING ERRCODE = 'RB003', MESSAGE = 'incompatible_gate';
    END IF;
    IF TG_OP = 'UPDATE' THEN NEW.version := OLD.version + 1; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER slot_guard BEFORE INSERT OR UPDATE ON ramp.slot
FOR EACH ROW EXECUTE FUNCTION ramp.check_slot();

CREATE FUNCTION ramp.record_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO ramp.change(action, old_day, new_day, before_data, after_data)
    VALUES (CASE WHEN TG_OP = 'INSERT' THEN 'created' WHEN NEW.cancelled THEN 'cancelled'
                 WHEN OLD.cancelled THEN 'restored' ELSE 'edited' END,
            OLD.day, NEW.day, to_jsonb(OLD) - 'span', to_jsonb(NEW) - 'span');
    -- Invalidate all views after commit. Neither names nor plates leave the database here.
    PERFORM pg_notify('ramp_changed', '');
    RETURN NULL;
END $$;
CREATE TRIGGER slot_journal AFTER INSERT OR UPDATE ON ramp.slot
FOR EACH ROW EXECUTE FUNCTION ramp.record_change();

CREATE FUNCTION ramp.write_slot(op text, target integer, body jsonb) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
    s ramp.slot;
    result ramp.slot;
BEGIN
    IF op NOT IN ('create','edit','cancel','restore') OR op IS NULL OR body IS NULL
       OR jsonb_typeof(body) <> 'object' THEN
        RAISE EXCEPTION USING ERRCODE = 'RB004', MESSAGE = 'invalid_request';
    END IF;
    IF op <> 'create' THEN
        IF jsonb_typeof(body->'version') IS DISTINCT FROM 'number' THEN
            RAISE EXCEPTION USING ERRCODE = 'RB004', MESSAGE = 'invalid_version';
        END IF;
        SELECT * INTO s FROM ramp.slot WHERE id = target FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'RB001', MESSAGE = 'missing'; END IF;
        IF s.version IS DISTINCT FROM (body->>'version')::integer OR s.cancelled <> (op = 'restore') THEN
            RAISE EXCEPTION USING ERRCODE = 'RB002', MESSAGE = 'stale';
        END IF;
    END IF;
    IF op IN ('restore','cancel') THEN
        UPDATE ramp.slot SET cancelled = (op = 'cancel') WHERE id = target RETURNING * INTO result;
    ELSE
        IF (body->>'day') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
           OR jsonb_typeof(body->'carrier') IS DISTINCT FROM 'string'
           OR jsonb_typeof(body->'gate') IS DISTINCT FROM 'number'
           OR jsonb_typeof(body->'start') IS DISTINCT FROM 'number'
           OR jsonb_typeof(body->'minutes') IS DISTINCT FROM 'number'
           OR (body->>'kind' <> 'service' AND jsonb_typeof(body->'plate') IS DISTINCT FROM 'string') THEN
            RAISE EXCEPTION USING ERRCODE = 'RB004', MESSAGE = 'invalid_request';
        END IF;
        s.day := (body->>'day')::date;
        s.gate := (body->>'gate')::integer;
        s.start := (body->>'start')::integer;
        s.minutes := (body->>'minutes')::integer;
        s.kind := body->>'kind';
        s.cargo := CASE WHEN s.kind = 'service' THEN 'dry' ELSE body->>'cargo' END;
        s.carrier := btrim(body->>'carrier');
        s.plate := CASE WHEN s.kind = 'service' THEN '' ELSE ramp.plate(body->>'plate') END;
        IF op = 'create' THEN
            INSERT INTO ramp.slot(day, gate, start, minutes, kind, cargo, carrier, plate)
            VALUES (s.day, s.gate, s.start, s.minutes, s.kind, s.cargo, s.carrier, s.plate)
            RETURNING * INTO result;
        ELSE
            UPDATE ramp.slot SET day = s.day, gate = s.gate, start = s.start, minutes = s.minutes,
                   kind = s.kind, cargo = s.cargo, carrier = s.carrier, plate = s.plate
            WHERE id = target RETURNING * INTO result;
        END IF;
    END IF;
    RETURN to_jsonb(result) - 'span';
END $$;

-- Subtract the occupied multirange before enumerating the 15-minute grid. A suggestion
-- is advisory: only the two exclusion constraints can arbitrate concurrent writes.
CREATE FUNCTION ramp.options(body jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE
    d date := (body->>'day')::date;
    desired integer := (body->>'start')::integer;
    len integer := (body->>'minutes')::integer;
    vehicle text := CASE WHEN body->>'kind' = 'service' THEN '' ELSE ramp.plate(body->>'plate') END;
BEGIN
    IF d IS NULL OR d NOT BETWEEN '2000-01-01' AND '2099-12-31'
       OR (body->>'day') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       OR desired IS NULL OR desired NOT BETWEEN 480 AND 1185 OR desired % 15 <> 0
       OR len IS NULL OR len NOT BETWEEN 30 AND 240 OR len % 15 <> 0
       OR coalesce(body->>'cargo','') NOT IN ('dry','cold','wide')
       OR coalesce(body->>'kind','') NOT IN ('in','out','service') THEN
        RAISE EXCEPTION USING ERRCODE = 'RB004', MESSAGE = 'invalid_request';
    END IF;
    RETURN (WITH free AS (
        SELECT g.id AS gate, g.equipment,
               unnest('{[480,1200)}'::int4multirange - coalesce(range_agg(s.span), '{}'::int4multirange)) AS gap
        FROM ramp.gate g LEFT JOIN ramp.slot s ON s.day = d AND NOT s.cancelled
             AND s.id IS DISTINCT FROM (body->>'id')::integer
             AND (s.gate = g.id OR (vehicle <> '' AND s.plate = vehicle))
        WHERE ramp.fits(g.equipment, body->>'cargo', body->>'kind') GROUP BY g.id
    ), ranked AS (
        SELECT gate, t AS start, abs(t - desired) AS delta, t < desired AS earlier,
               gate <> (body->>'gate')::integer AS other, equipment <> 'dry' AS special
        FROM free CROSS JOIN LATERAL generate_series(lower(gap), upper(gap)-len, 15) AS t
        ORDER BY delta, earlier, other, special, gate LIMIT 5
    ) SELECT coalesce(jsonb_agg(jsonb_build_object('gate',gate,'start',start)
               ORDER BY delta, earlier, other, special, gate), '[]'::jsonb) FROM ranked);
END $$;

CREATE FUNCTION ramp.board(d date) RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT jsonb_build_object('day',d,
        'gates', (SELECT jsonb_agg(g ORDER BY g.id) FROM ramp.gate g),
        'slots', coalesce((SELECT jsonb_agg(to_jsonb(s)-'span' ORDER BY s.gate,s.start)
                           FROM ramp.slot s WHERE s.day = d AND NOT s.cancelled), '[]'),
        'history', coalesce((SELECT jsonb_agg(h ORDER BY h.seq DESC) FROM (
            SELECT seq, at, action, before_data AS previous, after_data AS slot
            FROM ramp.change WHERE old_day = d OR new_day = d ORDER BY seq DESC LIMIT 100
        ) h), '[]'))
$$;
