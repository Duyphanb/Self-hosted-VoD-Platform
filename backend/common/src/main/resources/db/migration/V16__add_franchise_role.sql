ALTER TABLE titles ADD COLUMN franchise_role varchar(16);

ALTER TABLE titles ADD CONSTRAINT ck_titles_franchise_role CHECK (
    franchise_role IS NULL OR (
        franchise_id IS NOT NULL AND
        franchise_role IN ('MAIN', 'SIDE_STORY', 'SPIN_OFF', 'SPECIAL', 'RECAP', 'ALTERNATIVE')
    )
);
