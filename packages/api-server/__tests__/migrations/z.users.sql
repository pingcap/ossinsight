CREATE USER IF NOT EXISTS 'executoruser'@'%' IDENTIFIED BY 'executorpassword';
GRANT SELECT ON gharchive_dev.* TO 'executoruser'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON gharchive_dev.cache TO 'executoruser'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON gharchive_dev.cached_table_cache TO 'executoruser'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON gharchive_dev.github_repos TO 'executoruser'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON gharchive_dev.sys_users TO 'executoruser'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON gharchive_dev.sys_accounts TO 'executoruser'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON gharchive_dev.sys_subscribed_repos TO 'executoruser'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON gharchive_dev.sys_repo_milestones TO 'executoruser'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON gharchive_dev.sys_repo_milestone_types TO 'executoruser'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON gharchive_dev.sys_sent_repo_milestones TO 'executoruser'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON gharchive_dev.stats_query_summary TO 'executoruser'@'%';
GRANT SELECT, INSERT ON gharchive_dev.stats_api_requests TO 'executoruser'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON gharchive_dev.explorer_questions TO 'executoruser'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON gharchive_dev.explorer_recommend_questions TO 'executoruser'@'%';

CREATE SQL SECURITY DEFINER VIEW gharchive_dev.explorer_public_github_users AS
SELECT id, login, type, name, organization, country_code, followers, followings, created_at, updated_at
FROM gharchive_dev.github_users;

CREATE USER IF NOT EXISTS 'webshelluser'@'%' IDENTIFIED BY 'webshellpassword';
GRANT SELECT ON gharchive_dev.github_events TO 'webshelluser'@'%';
GRANT SELECT ON gharchive_dev.github_repos TO 'webshelluser'@'%';
GRANT SELECT, SHOW VIEW ON gharchive_dev.explorer_public_github_users TO 'webshelluser'@'%';
GRANT SELECT ON gharchive_dev.github_repo_topics TO 'webshelluser'@'%';
GRANT SELECT ON gharchive_dev.trending_repos TO 'webshelluser'@'%';

FLUSH PRIVILEGES;
