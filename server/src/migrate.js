// Brings an existing database up to date on startup (works on MySQL and MariaDB) — no manual re-import needed.
import { query } from './db.js';
import { config } from './config.js';

async function hasColumn(table, column) {
  const rows = await query('SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ?',
    [config.db.database, table, column]);
  return rows.length > 0;
}
async function addColumn(table, column, ddl) {
  if (!(await hasColumn(table, column))) await query(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}

export async function migrate() {
  await addColumn('users', 'status', "VARCHAR(20) NOT NULL DEFAULT 'active'");
  await addColumn('projects', 'publish_kit', 'LONGTEXT NULL');
  await addColumn('posters', 'publish_kit', 'LONGTEXT NULL');
  await addColumn('publications', 'post_url', 'VARCHAR(500) NULL');

  await query(`CREATE TABLE IF NOT EXISTS social_accounts (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    platform VARCHAR(20) NOT NULL,
    account_id VARCHAR(100) NOT NULL,
    name VARCHAR(255) NULL,
    username VARCHAR(255) NULL,
    avatar VARCHAR(1000) NULL,
    access_enc TEXT NOT NULL,
    refresh_enc TEXT NULL,
    expires_at DATETIME NULL,
    token_created_at DATETIME NULL,
    meta TEXT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'active',
    last_error TEXT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uniq_acct (user_id, platform, account_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await query(`CREATE TABLE IF NOT EXISTS oauth_states (
    state VARCHAR(64) PRIMARY KEY,
    user_id INT NOT NULL,
    platform VARCHAR(20) NOT NULL,
    verifier VARCHAR(128) NULL,
    expires_at DATETIME NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await query('DELETE FROM oauth_states WHERE expires_at < NOW()');
}
