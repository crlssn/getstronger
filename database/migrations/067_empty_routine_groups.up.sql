-- Deleting an exercise used to leave behind any block it was the last one in,
-- and a timed routine holding an empty block is no longer offered as guided.
DELETE
FROM public.routine_groups g
WHERE NOT EXISTS (SELECT 1 FROM public.exercises_routines er WHERE er.group_id = g.id);
