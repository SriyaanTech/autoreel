-- Demo logins for testing. Import in phpMyAdmin AFTER schema.sql (select the autoreel database → Import).
--   Admin:    admin@demo.com / Admin@12345   (full access + Admin page)
--   Customer: demo@demo.com  / Demo@12345    (30-day free trial)
-- DELETE these accounts (or change the passwords) before you go live.
USE autoreel;
INSERT INTO users (email, name, password_hash, is_admin, trial_ends_at) VALUES
  ('admin@demo.com', 'Demo Admin', 'scrypt$bb25d89e9ec96d328b75ff70e5952729$28753f1a8b1620032ba6a9051167c925fcfd1b9d890c8076c97f74a01be76abb03eaf1e7e53368b296c8ef231c2f9129b512daee3fb6bc17d4e6841e6168c0ba', 1, NULL),
  ('demo@demo.com', 'Demo Customer', 'scrypt$c702d5761652026686f4faa7bae19e0a$2997b6c1da2061a330569669c268706ac580227427f2b9cf91f3b597d212a32d5c36c8f748bcdfc7cdb0641e09cb36a32931168d3d391099210b721642862d32', 0, DATE_ADD(NOW(), INTERVAL 30 DAY))
ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), is_admin = VALUES(is_admin), trial_ends_at = VALUES(trial_ends_at);
