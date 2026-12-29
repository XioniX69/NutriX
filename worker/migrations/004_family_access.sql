CREATE TABLE IF NOT EXISTS family_invites (
    family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    code TEXT PRIMARY KEY,
    role TEXT NOT NULL CHECK(role IN ('member','shopper_only')),
    expires_at INTEGER NOT NULL,
    UNIQUE(family_id, role)
);

CREATE TRIGGER IF NOT EXISTS revoke_family_invites AFTER UPDATE OF owner_tg_id ON families
BEGIN
    DELETE FROM family_invites WHERE family_id = NEW.id;
END;

CREATE TABLE IF NOT EXISTS family_guest_portions (
    family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    date_str TEXT NOT NULL,
    slot_key TEXT NOT NULL,
    recipe_id TEXT NOT NULL,
    grams INTEGER NOT NULL,
    items_json TEXT NOT NULL,
    PRIMARY KEY(family_id,date_str,slot_key)
);

CREATE TABLE IF NOT EXISTS family_check_versions (
    family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    prefix TEXT NOT NULL,
    version INTEGER NOT NULL,
    PRIMARY KEY(family_id,prefix)
);

CREATE TABLE IF NOT EXISTS family_check_requests (
    family_id TEXT NOT NULL,
    tg_id INTEGER NOT NULL,
    request_id TEXT NOT NULL,
    operation TEXT NOT NULL,
    PRIMARY KEY(family_id,tg_id,request_id),
    FOREIGN KEY(family_id,tg_id) REFERENCES family_members(family_id,tg_id) ON DELETE CASCADE
);

CREATE TRIGGER IF NOT EXISTS clear_replaced_guest_portion AFTER UPDATE OF recipe_id ON family_shared_meals
WHEN OLD.recipe_id <> NEW.recipe_id
BEGIN
    DELETE FROM family_guest_portions WHERE family_id = NEW.family_id AND slot_key = NEW.slot_key
        AND (CAST(strftime('%w',date_str) AS INTEGER)+6)%7 = NEW.day_index AND recipe_id <> NEW.recipe_id;
END;

CREATE TRIGGER IF NOT EXISTS clear_new_shared_guest_portion AFTER INSERT ON family_shared_meals
BEGIN
    DELETE FROM family_guest_portions WHERE family_id = NEW.family_id AND slot_key = NEW.slot_key
        AND (CAST(strftime('%w',date_str) AS INTEGER)+6)%7 = NEW.day_index AND recipe_id <> NEW.recipe_id;
END;
