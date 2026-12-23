-- Response times per route and hour as a histogram, for the owner's p50, p95 and p99. A bucket is an index into
-- BOUNDS_MS (api/app/core/ops/request_times.py). Written by the operational counter; rows older than 14 days are deleted.
-- Safe to run again, as every core file is: the table is created only if missing.
CREATE TABLE IF NOT EXISTS request_latency_hour (
  hour timestamptz NOT NULL,
  route text NOT NULL CHECK (length(route) <= 200),
  bucket smallint NOT NULL CHECK (bucket >= 0),
  requests bigint NOT NULL CHECK (requests > 0),
  failures bigint NOT NULL DEFAULT 0 CHECK (failures >= 0 AND failures <= requests),
  PRIMARY KEY (hour, route, bucket)
);
