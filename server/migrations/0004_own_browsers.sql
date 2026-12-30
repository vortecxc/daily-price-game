-- 1 for browsers the owner marked as their own in the dashboard, so test plays can be left out of the figures.
ALTER TABLE players ADD COLUMN mine INTEGER NOT NULL DEFAULT 0;
