USE piwigo_clone;

CREATE TABLE piwigo_users (
  id INT NOT NULL PRIMARY KEY,
  username VARCHAR(255) NOT NULL,
  mail_address VARCHAR(255) NULL
) ENGINE=MyISAM;

CREATE TABLE piwigo_user_infos (
  user_id INT NOT NULL PRIMARY KEY,
  status VARCHAR(32) NOT NULL,
  registration_date DATETIME NULL,
  level INT NOT NULL
) ENGINE=MyISAM;

CREATE TABLE piwigo_groups (
  id INT NOT NULL PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  is_default TINYINT(1) NOT NULL
) ENGINE=MyISAM;

CREATE TABLE piwigo_user_group (
  user_id INT NOT NULL,
  group_id INT NOT NULL,
  PRIMARY KEY (user_id, group_id)
) ENGINE=MyISAM;

CREATE TABLE piwigo_user_access (
  user_id INT NOT NULL,
  cat_id INT NOT NULL,
  PRIMARY KEY (user_id, cat_id)
) ENGINE=MyISAM;

CREATE TABLE piwigo_group_access (
  group_id INT NOT NULL,
  cat_id INT NOT NULL,
  PRIMARY KEY (group_id, cat_id)
) ENGINE=MyISAM;

CREATE TABLE piwigo_categories (
  id INT NOT NULL PRIMARY KEY,
  id_uppercat INT NULL,
  uppercats VARCHAR(255) NOT NULL,
  status VARCHAR(32) NOT NULL,
  visible TINYINT(1) NOT NULL,
  community_user INT NULL
) ENGINE=MyISAM;

CREATE TABLE piwigo_config (
  param VARCHAR(128) NOT NULL PRIMARY KEY,
  value TEXT NOT NULL
) ENGINE=MyISAM;

CREATE TABLE piwigo_community_permissions (
  id INT NOT NULL PRIMARY KEY,
  type VARCHAR(64) NOT NULL,
  group_id INT NULL,
  user_id INT NULL,
  category_id INT NULL,
  user_album TINYINT(1) NOT NULL,
  `recursive` TINYINT(1) NOT NULL,
  create_subcategories TINYINT(1) NOT NULL,
  moderated TINYINT(1) NOT NULL,
  nb_photos INT NULL,
  storage INT NULL
) ENGINE=MyISAM;

CREATE TABLE piwigo_community_delete_grants (
  owner_user_id INT NOT NULL,
  grantee_user_id INT NOT NULL,
  granted_on BIGINT NOT NULL,
  accepted_on BIGINT NULL,
  PRIMARY KEY (owner_user_id, grantee_user_id)
) ENGINE=MyISAM;

CREATE TABLE piwigo_images (
  id INT NOT NULL PRIMARY KEY,
  added_by INT NOT NULL,
  storage_category_id INT NULL,
  level INT NOT NULL
) ENGINE=MyISAM;

CREATE TABLE piwigo_image_category (
  image_id INT NOT NULL,
  category_id INT NOT NULL,
  PRIMARY KEY (image_id, category_id)
) ENGINE=MyISAM;

CREATE TABLE piwigo_plugins (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  state VARCHAR(32) NOT NULL,
  version VARCHAR(32) NOT NULL
) ENGINE=MyISAM;

CREATE TABLE piwigo_wabp_whatsapp_links (
  user_id INT NOT NULL,
  scope_id VARCHAR(255) NOT NULL,
  whatsapp_jid VARCHAR(255) NOT NULL,
  linked_on DATETIME NOT NULL,
  last_used_on DATETIME NULL,
  PRIMARY KEY (user_id, scope_id, whatsapp_jid)
) ENGINE=InnoDB;

CREATE TABLE piwigo_wabp_whatsapp_accounts (
  user_id INT NOT NULL PRIMARY KEY,
  created_on DATETIME NOT NULL,
  password_setup_on DATETIME NULL
) ENGINE=InnoDB;

INSERT INTO piwigo_users (id, username, mail_address)
VALUES (4, 'before-myisam', 'fixture@example.test');

INSERT INTO piwigo_user_infos (user_id, status, registration_date, level)
VALUES (4, 'normal', '2026-08-01 10:00:00', 0);

INSERT INTO piwigo_groups (id, name, is_default)
VALUES (2, 'fixture-group', 1);

INSERT INTO piwigo_user_group (user_id, group_id)
VALUES (4, 2);

INSERT INTO piwigo_user_access (user_id, cat_id)
VALUES (4, 1);

INSERT INTO piwigo_group_access (group_id, cat_id)
VALUES (2, 1);

INSERT INTO piwigo_categories
  (id, id_uppercat, uppercats, status, visible, community_user)
VALUES (1, NULL, '1', 'public', 1, 4);

INSERT INTO piwigo_config (param, value)
VALUES
  ('allow_user_registration', 'true'),
  ('community', 'a:2:{s:11:"user_albums";b:0;s:18:"user_albums_parent";N;}'),
  ('local_admin_approval_registration_open', 'true');

INSERT INTO piwigo_community_permissions
  (id, type, group_id, user_id, category_id, user_album, `recursive`,
   create_subcategories, moderated, nb_photos, storage)
VALUES (1, 'any_registered_user', NULL, NULL, 1, 0, 1, 1, 0, -1, NULL);

INSERT INTO piwigo_community_delete_grants
  (owner_user_id, grantee_user_id, granted_on, accepted_on)
VALUES (4, 4, 1753000000, NULL);

INSERT INTO piwigo_images (id, added_by, storage_category_id, level)
VALUES (7, 4, 1, 0);

INSERT INTO piwigo_image_category (image_id, category_id)
VALUES (7, 1);

INSERT INTO piwigo_plugins (id, state, version)
VALUES ('community', 'active', '16.f');

INSERT INTO piwigo_wabp_whatsapp_links
  (user_id, scope_id, whatsapp_jid, linked_on, last_used_on)
VALUES (4, 'before-innodb', '351900000000@c.us', '2026-08-01 11:00:00', NULL);

INSERT INTO piwigo_wabp_whatsapp_accounts
  (user_id, created_on, password_setup_on)
VALUES (4, '2026-08-01 11:00:00', NULL);

CREATE USER 'snapshot'@'%' IDENTIFIED BY 'local-test-only-snapshot';
GRANT RELOAD ON *.* TO 'snapshot'@'%';
GRANT SELECT ON piwigo_clone.* TO 'snapshot'@'%';

CREATE USER 'snapshot_no_lock'@'%' IDENTIFIED BY 'local-test-only-no-lock';
GRANT SELECT ON piwigo_clone.* TO 'snapshot_no_lock'@'%';

CREATE USER 'fixture_writer'@'%' IDENTIFIED BY 'local-test-only-writer';
GRANT SELECT, UPDATE ON piwigo_clone.piwigo_users TO 'fixture_writer'@'%';
GRANT SELECT, UPDATE ON piwigo_clone.piwigo_wabp_whatsapp_links TO 'fixture_writer'@'%';

FLUSH PRIVILEGES;
