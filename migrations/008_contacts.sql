-- Personal address book. Entries are owned by one user and are not shared between users.
CREATE TABLE IF NOT EXISTS contacts (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    name TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (owner_user_id, email)
);

CREATE INDEX IF NOT EXISTS idx_contacts_owner ON contacts (owner_user_id, email);
