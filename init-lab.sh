#!/bin/sh
# Initialize once per local data set. Preserve these files with the volumes.
set -eu
cd "$(dirname "$0")"
umask 077
if [ -e .env ] || [ -e ha/patroni.yml ]; then
  echo "Local configuration already exists. Refusing to replace it." >&2
  exit 1
fi
db=$(openssl rand -hex 24)
repl=$(openssl rand -hex 24)
printf 'CARDNET_DB_PASSWORD=%s\n' "$db" > .env
sed -e "s/__DB_PASSWORD__/$db/g" -e "s/__REPLICATION_PASSWORD__/$repl/g" ha/patroni.template.yml >ha/patroni.yml
# Patroni runs as postgres inside the container.
chmod 644 ha/patroni.yml
