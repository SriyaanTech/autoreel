-- AutoReel Studio v2 (multi-user SaaS) database
-- Import this file in phpMyAdmin (Import tab) or run: mysql -u root -p < schema.sql
-- Upgrading from v1 (single user)? v1 tables have no user_id. Drop the old `autoreel` database first
-- (phpMyAdmin → autoreel → Operations → Drop the database), then import this file.

CREATE DATABASE IF NOT EXISTS autoreel CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE autoreel;

/* ---------------- accounts ---------------- */
CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(255) NOT NULL UNIQUE,
  name VARCHAR(120) NULL,
  password_hash VARCHAR(255) NOT NULL,
  is_admin TINYINT(1) NOT NULL DEFAULT 0,
  trial_ends_at DATETIME NULL,
  razorpay_customer_id VARCHAR(64) NULL,
  last_login_at DATETIME NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Login sessions (only a SHA-256 hash of the cookie token is stored)
CREATE TABLE IF NOT EXISTS sessions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at DATETIME NOT NULL,
  user_agent VARCHAR(255) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Each customer's own API keys, encrypted with AES-256-GCM (APP_SECRET). Never stored in plain text.
CREATE TABLE IF NOT EXISTS user_keys (
  user_id INT NOT NULL,
  k VARCHAR(50) NOT NULL,
  v_enc TEXT NOT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, k),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Razorpay subscriptions (monthly / yearly)
CREATE TABLE IF NOT EXISTS subscriptions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  razorpay_subscription_id VARCHAR(64) NOT NULL UNIQUE,
  plan_key ENUM('monthly','yearly') NOT NULL,
  plan_id VARCHAR(64) NOT NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'created',
  current_end DATETIME NULL,
  cancel_at_cycle_end TINYINT(1) NOT NULL DEFAULT 0,
  short_url VARCHAR(255) NULL,
  last_event VARCHAR(60) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX (user_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Every successful charge (for your records / invoices)
CREATE TABLE IF NOT EXISTS payments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  razorpay_payment_id VARCHAR(64) NOT NULL UNIQUE,
  razorpay_subscription_id VARCHAR(64) NULL,
  amount INT NULL,
  currency VARCHAR(10) NULL,
  status VARCHAR(30) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Webhook de-duplication (Razorpay retries deliveries)
CREATE TABLE IF NOT EXISTS webhook_events (
  event_id VARCHAR(100) PRIMARY KEY,
  event VARCHAR(60) NOT NULL,
  received_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

/* ---------------- per-user preferences (brand kit etc.) ---------------- */
CREATE TABLE IF NOT EXISTS settings (
  user_id INT NOT NULL,
  k VARCHAR(100) NOT NULL,
  v LONGTEXT NULL,
  PRIMARY KEY (user_id, k),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

/* ---------------- videos ---------------- */
CREATE TABLE IF NOT EXISTS projects (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  title VARCHAR(255) NOT NULL,
  topic TEXT NOT NULL,
  format ENUM('vertical','horizontal','square') NOT NULL DEFAULT 'vertical',
  target_duration INT NOT NULL DEFAULT 45,
  tone VARCHAR(100) DEFAULT 'energetic, informative',
  audience VARCHAR(255) DEFAULT NULL,
  style_preset VARCHAR(50) NOT NULL DEFAULT 'bold',
  media_provider VARCHAR(30) NOT NULL DEFAULT 'pexels',
  status VARCHAR(30) NOT NULL DEFAULT 'draft',
  research_md LONGTEXT NULL,
  sources LONGTEXT NULL,
  script LONGTEXT NULL,
  caption TEXT NULL,
  hashtags TEXT NULL,
  video_file VARCHAR(500) NULL,
  thumbnail_file VARCHAR(500) NULL,
  auto_publish TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX (user_id, updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS scenes (
  id INT AUTO_INCREMENT PRIMARY KEY,
  project_id INT NOT NULL,
  idx INT NOT NULL,
  narration TEXT NULL,
  on_screen_text VARCHAR(500) NULL,
  visual_query VARCHAR(500) NULL,
  visual_prompt TEXT NULL,
  duration DECIMAL(6,2) NOT NULL DEFAULT 5.00,
  media_source VARCHAR(30) NULL,
  media_file VARCHAR(500) NULL,
  media_credit VARCHAR(500) NULL,
  voice_file VARCHAR(500) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  INDEX (project_id, idx)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS jobs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  project_id INT NULL,
  type VARCHAR(30) NOT NULL,
  status ENUM('queued','running','done','failed') NOT NULL DEFAULT 'queued',
  progress INT NOT NULL DEFAULT 0,
  message VARCHAR(500) NULL,
  log LONGTEXT NULL,
  error TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  INDEX (project_id),
  INDEX (user_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS publications (
  id INT AUTO_INCREMENT PRIMARY KEY,
  project_id INT NULL,
  poster_id INT NULL,
  channel_id VARCHAR(100) NOT NULL,
  channel_name VARCHAR(255) NULL,
  service VARCHAR(50) NULL,
  buffer_post_id VARCHAR(100) NULL,
  mode VARCHAR(30) NOT NULL DEFAULT 'addToQueue',
  due_at DATETIME NULL,
  status ENUM('queued','sent','failed') NOT NULL DEFAULT 'queued',
  error TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  INDEX (poster_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Topics queued for fully automatic production + upload
CREATE TABLE IF NOT EXISTS schedule (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  topic TEXT NOT NULL,
  format ENUM('vertical','horizontal','square') NOT NULL DEFAULT 'vertical',
  target_duration INT NOT NULL DEFAULT 45,
  style_preset VARCHAR(50) NOT NULL DEFAULT 'bold',
  run_at DATETIME NOT NULL,
  publish_mode VARCHAR(30) NOT NULL DEFAULT 'addToQueue',
  status ENUM('pending','running','done','failed') NOT NULL DEFAULT 'pending',
  project_id INT NULL,
  error TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX (status, run_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

/* ---------------- posters ---------------- */
CREATE TABLE IF NOT EXISTS posters (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  prompt TEXT NOT NULL,
  size VARCHAR(20) NOT NULL DEFAULT 'post',
  template VARCHAR(20) NOT NULL DEFAULT 'bold',
  bg_source VARCHAR(20) NOT NULL DEFAULT 'stock',
  headline VARCHAR(255) NULL,
  subheadline VARCHAR(500) NULL,
  points TEXT NULL,
  cta VARCHAR(120) NULL,
  footer VARCHAR(255) NULL,
  image_query VARCHAR(255) NULL,
  image_prompt TEXT NULL,
  bg_file VARCHAR(255) NULL,
  bg_credit VARCHAR(255) NULL,
  image_file VARCHAR(255) NULL,
  caption TEXT NULL,
  hashtags TEXT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'queued',
  error TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

