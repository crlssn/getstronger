-- Deleting a workout sweeps its notifications by payload ->> 'workoutId', and
-- deleting an account sweeps the ones it acted in by payload ->> 'actorId'.
-- Neither names a user, so no index on notifications served them: each delete
-- scanned every notification anyone had received. At 500,000 notifications the
-- workout sweep drops from 81.6 ms to 0.15 ms.
--
-- A partial index WHERE payload ? 'workoutId' would be smaller, but the planner
-- only uses it when the query states that predicate, and these do not.

CREATE INDEX idx_notifications_payload_workout_id
    ON public.notifications ((payload ->> 'workoutId'));

CREATE INDEX idx_notifications_payload_actor_id
    ON public.notifications ((payload ->> 'actorId'));
