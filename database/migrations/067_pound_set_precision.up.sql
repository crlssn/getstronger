-- A set entered in pounds was stored rounded to the hundredth of a kilogram,
-- which is too coarse to give the pounds back: 135 lb read as 134.99. The
-- server now stores the conversion unrounded, and a repeat of an old weight
-- would outrank the rounded set and take its record, so old sets follow.
--
-- Plates come in quarter pounds, and quarter pounds are far enough apart that
-- each has its own hundredth of a kilogram. So the entered weight is the
-- nearest quarter pound, provided it rounds back to what was stored. A set it
-- does not hold for was entered as something finer, and is left as it is.
--
-- The product is taken in DOUBLE PRECISION because it has to equal the
-- server's bit for bit for the two to tie.
WITH recovered AS (SELECT id,
                          round(weight / 0.45359237 * 4) / 4 * 0.45359237::DOUBLE PRECISION AS kilograms
                   FROM public.sets
                   WHERE weight_unit = 'lb')
UPDATE public.sets s
SET weight = r.kilograms
FROM recovered r
WHERE s.id = r.id
  AND s.weight <> r.kilograms
  AND round(r.kilograms::NUMERIC, 2) = s.weight::NUMERIC;
