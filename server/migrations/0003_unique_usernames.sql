-- The username as compared with others: lower case, without spaces or punctuation (see nameKey in account.js).
ALTER TABLE accounts ADD COLUMN name_key TEXT;
UPDATE accounts SET name_key = replace(replace(replace(replace(lower(nickname), ' ', ''), '_', ''), '.', ''), '-', '');
CREATE UNIQUE INDEX accounts_name ON accounts (name_key);
