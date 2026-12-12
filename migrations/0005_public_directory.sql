-- Public data is deliberately separate from accounts, staff and internal clinic data.
-- clinics.directory_visible remains the single publication flag.
CREATE TABLE IF NOT EXISTS clinic_directory_profiles (
 clinic_id INTEGER PRIMARY KEY REFERENCES clinics(id) ON DELETE CASCADE,
 profile_json TEXT NOT NULL CHECK(json_valid(profile_json))
);
CREATE INDEX IF NOT EXISTS clinics_directory_page ON clinics(directory_visible,id);
