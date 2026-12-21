-- Current title derivatives only. The viewer projection continues to require PUBLISHED.
CREATE VIEW public.admin_image_variants AS
SELECT v.title_id AS owner_id, v.kind, v.version, v.variant, v.width, v.height,
       v.byte_length, v.sha256, v.object_key
FROM public.title_image_sets s JOIN public.title_image_variants v ON v.version = s.version
WHERE s.is_current;
