-- No JIT compilation for the app's queries (roadmap P.8). The library's filter counts
-- (`facetsOf`) look expensive to the planner (the tag levels' `generate_series` is
-- estimated at 1000 rows), so each one was compiled, which took longer than running it:
-- on 42k versions, 138 ms of the tag counts' 204 ms, and the counts run side by side, so
-- a search waited over a second for them. Applies to connections opened after it.
DO $$
BEGIN
  EXECUTE format('ALTER DATABASE %I SET jit = off', current_database());
END
$$;
