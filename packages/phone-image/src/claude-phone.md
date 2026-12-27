# This machine

This is the Linux inside an Android phone: there is no Docker, and no hard links.

- Services are started with `jarvis-phone service start <name>` (mysql, mariadb, redis,
  meilisearch, mailpit; `jarvis-phone service list` shows what is installed) and listen on
  127.0.0.1: MySQL 3306, MariaDB 3307, Redis 6379.
- Database root over TCP has the password in /var/lib/jarvis/services/db-password: a project's
  .env needs DB_HOST=127.0.0.1 and that DB_PASSWORD. `mysql` and `mariadb` need none.
- Keep the number of parallel processes low: Android kills them past about 32 in total.

