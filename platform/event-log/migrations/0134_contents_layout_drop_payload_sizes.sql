-- Licensed to the Apache Software Foundation (ASF) under one
-- or more contributor license agreements.  See the NOTICE file
-- distributed with this work for additional information
-- regarding copyright ownership.  The ASF licenses this file
-- to you under the Apache License, Version 2.0 (the
-- "License"); you may not use this file except in compliance
-- with the License.  You may obtain a copy of the License at
--
--     http://www.apache.org/licenses/LICENSE-2.0
--
-- Unless required by applicable law or agreed to in writing,
-- software distributed under the License is distributed on an
-- "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
-- KIND, either express or implied.  See the License for the
-- specific language governing permissions and limitations
-- under the License.

-- SQLite requires foreign_keys = OFF outside the transaction to drop and swap
-- a parent table without rewriting child REFERENCES or triggering cascades.
-- Rebuild contents with fixed-width metadata columns before content_sha256 and
-- payload BLOB so metadata reads avoid walking payload overflow chains, inline
-- payload_size (kept plain without indexes or generated columns for blob_open),
-- and drop the redundant content_payload_sizes shadow table and its triggers.
PRAGMA foreign_keys = OFF;

DROP TRIGGER IF EXISTS content_payload_sizes_insert;
DROP TRIGGER IF EXISTS content_payload_sizes_update;
DROP TRIGGER IF EXISTS content_payload_sizes_delete;
DROP TABLE IF EXISTS content_payload_sizes;

CREATE TABLE contents_new (
    id INTEGER PRIMARY KEY,
    encoding INTEGER NOT NULL DEFAULT 0,
    logical_bytes INTEGER,
    payload_size INTEGER NOT NULL CHECK(payload_size >= 0),
    pack_id INTEGER REFERENCES content_packs(id),
    loose_id INTEGER REFERENCES loose_contents(id),
    content_sha256 TEXT NOT NULL UNIQUE,
    payload BLOB NOT NULL
);

INSERT INTO contents_new (
    id,
    encoding,
    logical_bytes,
    payload_size,
    pack_id,
    loose_id,
    content_sha256,
    payload
)
SELECT
    c.id,
    c.encoding,
    c.logical_bytes,
    CASE
        WHEN c.encoding = 4 THEN (
            SELECT
                CASE
                    WHEN COALESCE(c.logical_bytes, 0) <= 0
                        OR COALESCE(length(p.payload), 0) <= 0
                        OR COALESCE(p.logical_bytes, 0) <= 0
                    THEN 0
                    ELSE MAX(1, (c.logical_bytes * length(p.payload) + p.logical_bytes / 2) / p.logical_bytes)
                END
            FROM content_packs p
            WHERE p.id = c.pack_id
        )
        WHEN c.encoding = 5 THEN (
            SELECT length(l.payload)
            FROM loose_contents l
            WHERE l.id = c.loose_id
        )
        ELSE length(c.payload)
    END,
    c.pack_id,
    c.loose_id,
    c.content_sha256,
    c.payload
FROM contents c;

-- SQLite 3.25+ validates unrelated triggers/views referencing contents during
-- ALTER TABLE RENAME even though contents was just dropped and is being restored
-- by this very rename; scope legacy_alter_table strictly to the swap statement.
PRAGMA legacy_alter_table = ON;
DROP TABLE contents;
ALTER TABLE contents_new RENAME TO contents;
PRAGMA legacy_alter_table = OFF;

CREATE INDEX contents_pack_id ON contents(pack_id) WHERE pack_id IS NOT NULL;
CREATE INDEX contents_loose_id ON contents(loose_id) WHERE loose_id IS NOT NULL;

CREATE TRIGGER content_encoding_valid BEFORE INSERT ON contents
WHEN COALESCE(
    (
        NEW.encoding = 0
        AND NEW.logical_bytes IS NULL
        AND NEW.pack_id IS NULL
        AND NEW.loose_id IS NULL
        AND NEW.payload_size = length(NEW.payload)
    )
    OR (
        NEW.encoding IN (1, 2, 3)
        AND NEW.logical_bytes IS NOT NULL
        AND NEW.logical_bytes >= 0
        AND NEW.pack_id IS NULL
        AND NEW.loose_id IS NULL
        AND NEW.payload_size = length(NEW.payload)
    )
    OR (
        NEW.encoding = 4
        AND NEW.logical_bytes IS NOT NULL
        AND NEW.logical_bytes >= 0
        AND NEW.pack_id IS NOT NULL
        AND NEW.loose_id IS NULL
        AND length(NEW.payload) = 20
        AND NEW.payload_size IS NOT NULL
        AND EXISTS(
            SELECT 1 FROM content_packs p
            WHERE p.id = NEW.pack_id
              AND NEW.payload_size = CASE
                  WHEN NEW.logical_bytes <= 0 OR length(p.payload) <= 0 OR p.logical_bytes <= 0
                  THEN 0
                  ELSE MAX(1, (NEW.logical_bytes * length(p.payload) + p.logical_bytes / 2) / p.logical_bytes)
              END
        )
    )
    OR (
        NEW.encoding = 5
        AND NEW.logical_bytes IS NOT NULL
        AND NEW.logical_bytes >= 0
        AND NEW.pack_id IS NULL
        AND NEW.loose_id IS NOT NULL
        AND length(NEW.payload) = 8
        AND NEW.payload_size IS NOT NULL
        AND EXISTS(
            SELECT 1 FROM loose_contents l
            WHERE l.id = NEW.loose_id
              AND NEW.payload_size = length(l.payload)
        )
    ),
    0
) = 0
BEGIN
    SELECT RAISE(ABORT, 'invalid content encoding');
END;

CREATE TRIGGER content_immutable BEFORE UPDATE ON contents
WHEN COALESCE(
    (
        OLD.encoding = 0
        AND OLD.logical_bytes IS NULL
        AND OLD.pack_id IS NULL
        AND OLD.loose_id IS NULL
        AND NEW.id = OLD.id
        AND NEW.content_sha256 = OLD.content_sha256
        AND NEW.logical_bytes = length(OLD.payload)
        AND NEW.pack_id IS NULL
        AND NEW.loose_id IS NULL
        AND length(NEW.payload) < length(OLD.payload)
        AND NEW.payload_size = length(NEW.payload)
        AND CASE
            WHEN NEW.encoding IN (1, 3) THEN maka_content_bytes(NEW.payload, NEW.encoding) = OLD.payload
            WHEN NEW.encoding = 2 THEN length(OLD.payload) > 65536
            ELSE 0
        END
    )
    OR (
        OLD.encoding IN (0, 1, 2, 3)
        AND OLD.pack_id IS NULL
        AND OLD.loose_id IS NULL
        AND NEW.id = OLD.id
        AND NEW.content_sha256 = OLD.content_sha256
        AND NEW.encoding = 4
        AND NEW.pack_id IS NOT NULL
        AND NEW.loose_id IS NULL
        AND length(NEW.payload) = 20
        AND NEW.logical_bytes = COALESCE(OLD.logical_bytes, length(OLD.payload))
        AND NEW.payload_size IS NOT NULL
        AND EXISTS(
            SELECT 1 FROM content_packs p
            WHERE p.id = NEW.pack_id
              AND NEW.payload_size = CASE
                  WHEN NEW.logical_bytes <= 0 OR length(p.payload) <= 0 OR p.logical_bytes <= 0
                  THEN 0
                  ELSE MAX(1, (NEW.logical_bytes * length(p.payload) + p.logical_bytes / 2) / p.logical_bytes)
              END
        )
    )
    OR (
        OLD.encoding = 5
        AND OLD.pack_id IS NULL
        AND OLD.loose_id IS NOT NULL
        AND NEW.id = OLD.id
        AND NEW.content_sha256 = OLD.content_sha256
        AND NEW.encoding = 4
        AND NEW.pack_id IS NOT NULL
        AND NEW.loose_id IS NULL
        AND length(NEW.payload) = 20
        AND NEW.logical_bytes = OLD.logical_bytes
        AND NEW.payload_size IS NOT NULL
        AND EXISTS(
            SELECT 1 FROM content_packs p
            WHERE p.id = NEW.pack_id
              AND NEW.payload_size = CASE
                  WHEN NEW.logical_bytes <= 0 OR length(p.payload) <= 0 OR p.logical_bytes <= 0
                  THEN 0
                  ELSE MAX(1, (NEW.logical_bytes * length(p.payload) + p.logical_bytes / 2) / p.logical_bytes)
              END
        )
    )
    OR (
        OLD.encoding = 4
        AND OLD.pack_id IS NOT NULL
        AND OLD.loose_id IS NULL
        AND NEW.id = OLD.id
        AND NEW.content_sha256 = OLD.content_sha256
        AND NEW.encoding = 4
        AND NEW.pack_id IS NOT NULL
        AND NEW.pack_id != OLD.pack_id
        AND NEW.loose_id IS NULL
        AND length(NEW.payload) = 20
        AND NEW.logical_bytes = OLD.logical_bytes
        AND NEW.payload_size IS NOT NULL
        AND EXISTS(
            SELECT 1 FROM content_packs p
            WHERE p.id = NEW.pack_id
              AND NEW.payload_size = CASE
                  WHEN NEW.logical_bytes <= 0 OR length(p.payload) <= 0 OR p.logical_bytes <= 0
                  THEN 0
                  ELSE MAX(1, (NEW.logical_bytes * length(p.payload) + p.logical_bytes / 2) / p.logical_bytes)
              END
        )
    ),
    0
) = 0
BEGIN
    SELECT RAISE(ABORT, 'content is immutable');
END;

CREATE TRIGGER contents_delete_loose AFTER DELETE ON contents
WHEN OLD.loose_id IS NOT NULL
BEGIN
    DELETE FROM loose_contents WHERE id = OLD.loose_id;
END;

CREATE TRIGGER contents_pack_delete_loose AFTER UPDATE OF loose_id ON contents
WHEN OLD.loose_id IS NOT NULL AND NEW.loose_id IS NULL
BEGIN
    DELETE FROM loose_contents WHERE id = OLD.loose_id;
END;
