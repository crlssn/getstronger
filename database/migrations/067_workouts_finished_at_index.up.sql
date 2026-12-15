-- Workout lists now page newest-first by (finished_at, created_at, id): when a
-- session was trained, not when it was saved, so a backdated or offline-queued
-- session no longer reads as the latest. finished_at is kept to the minute, so
-- save time orders a minute's ties. 051's (user_id, created_at, id) index
-- ordered the old cursor; this one leads with user_id too, so
-- workouts_user_id_fkey's cascade still finds one.
CREATE INDEX workouts_user_id_finished_at_created_at_id_idx
    ON public.workouts (user_id, finished_at, created_at, id);

DROP INDEX public.workouts_user_id_created_at_id_idx;
