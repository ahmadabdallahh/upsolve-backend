ALTER TABLE analyses ADD COLUMN selection jsonb NULL;

ALTER TABLE analyses
  ADD CONSTRAINT analyses_selection_object_check CHECK (
    selection IS NULL OR jsonb_typeof(selection) = 'object'
  );
