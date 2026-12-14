CREATE TABLE public.ratings_scale_copy AS
SELECT id, user_id, title_id, rating, created_at, updated_at FROM ratings;

ALTER TABLE ratings DROP CONSTRAINT ratings_rating_check;
ALTER TABLE ratings ALTER COLUMN rating TYPE numeric(3,1) USING rating * 2;
ALTER TABLE ratings ADD CONSTRAINT ck_ratings_rating CHECK (rating BETWEEN 1.0 AND 10.0);

DO $$
BEGIN
    IF (SELECT count(*) FROM ratings) <> (SELECT count(*) FROM public.ratings_scale_copy)
       OR EXISTS (
            (SELECT id, user_id, title_id, rating * 2, created_at, updated_at FROM public.ratings_scale_copy
             EXCEPT SELECT id, user_id, title_id, rating, created_at, updated_at FROM ratings)
            UNION ALL
            (SELECT id, user_id, title_id, rating, created_at, updated_at FROM ratings
             EXCEPT SELECT id, user_id, title_id, rating * 2, created_at, updated_at FROM public.ratings_scale_copy)
       ) OR NOT EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'ratings' AND column_name = 'rating'
              AND data_type = 'numeric' AND numeric_precision = 3 AND numeric_scale = 1
       ) THEN
        RAISE EXCEPTION 'Personal rating scale verification failed';
    END IF;
END
$$;

DROP TABLE public.ratings_scale_copy;
