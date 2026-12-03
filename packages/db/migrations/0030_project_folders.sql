CREATE TABLE project_folders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id uuid NOT NULL,
  parent_id uuid,
  import_origin_id uuid,
  name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 80),
  normalized_name text NOT NULL CHECK(length(normalized_name) BETWEEN 1 AND 80),
  revision integer NOT NULL DEFAULT 1 CHECK(revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(id, user_id),
  UNIQUE(id, user_id, project_id),
  FOREIGN KEY(project_id, user_id) REFERENCES projects(id, user_id) ON DELETE CASCADE,
  FOREIGN KEY(parent_id, user_id, project_id) REFERENCES project_folders(id, user_id, project_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX project_folder_sibling_name ON project_folders(
  user_id,
  project_id,
  coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid),
  normalized_name
);
CREATE UNIQUE INDEX project_folder_import_origin ON project_folders(user_id, project_id, import_origin_id) WHERE import_origin_id IS NOT NULL;
CREATE INDEX project_folder_owner_project ON project_folders(user_id, project_id, parent_id, name);

ALTER TABLE resources ADD COLUMN project_folder_id uuid;
ALTER TABLE resources ADD CONSTRAINT resource_project_folder CHECK(project_folder_id IS NULL OR project_id IS NOT NULL);
ALTER TABLE resources ADD CONSTRAINT resource_owned_project_folder
  FOREIGN KEY(project_folder_id, user_id, project_id)
  REFERENCES project_folders(id, user_id, project_id)
  ON DELETE SET NULL(project_folder_id);
CREATE INDEX resource_project_folder ON resources(user_id, project_folder_id);
