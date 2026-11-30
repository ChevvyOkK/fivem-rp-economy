-- Run once against the server database (oxmysql's mysql_connection_string points at it).
-- The constraints are the last line of defence: even a bug in the resource cannot write a negative
-- balance, a negative item count or an item row for a player who does not exist.

CREATE TABLE IF NOT EXISTS economy_players (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  -- Rockstar license identifier: stable across name changes and reconnects.
  license VARCHAR(64) NOT NULL,
  name VARCHAR(64) NOT NULL,
  cash INT UNSIGNED NOT NULL,
  bank INT UNSIGNED NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY economy_players_license (license)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS economy_items (
  player_id INT UNSIGNED NOT NULL,
  item VARCHAR(32) NOT NULL,
  -- An empty stack is a deleted row, never a row with 0.
  count INT UNSIGNED NOT NULL,
  PRIMARY KEY (player_id, item),
  CONSTRAINT economy_items_count CHECK (count BETWEEN 1 AND 1000),
  CONSTRAINT economy_items_player_fk FOREIGN KEY (player_id) REFERENCES economy_players (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Append-only: every balance change with its reason. Replaying it gives the current balance.
CREATE TABLE IF NOT EXISTS economy_ledger (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  player_id INT UNSIGNED NOT NULL,
  account ENUM('cash', 'bank') NOT NULL,
  amount INT NOT NULL,
  balance_after INT UNSIGNED NOT NULL,
  reason VARCHAR(32) NOT NULL,
  counterparty_id INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY economy_ledger_player (player_id),
  KEY economy_ledger_created (created_at),
  CONSTRAINT economy_ledger_player_fk FOREIGN KEY (player_id) REFERENCES economy_players (id) ON DELETE RESTRICT,
  CONSTRAINT economy_ledger_counterparty_fk FOREIGN KEY (counterparty_id) REFERENCES economy_players (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
