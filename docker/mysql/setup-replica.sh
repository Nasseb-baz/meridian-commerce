#!/bin/sh
# Configure a new GTID replica, or resume the existing channel.
set -eu
export MYSQL_PWD="$ROOT_PASSWORD"

primary() { mysql --connect-timeout=3 -h db -uroot -e "$1"; }
replica() { mysql --connect-timeout=3 -h db-replica -uroot -e "$1"; }

status=$(replica "SHOW REPLICA STATUS\G")
if [ -z "$status" ]; then
    primary "
      CREATE USER IF NOT EXISTS '$REPLICATION_USER'@'%' IDENTIFIED BY '$REPLICATION_PASSWORD';
      ALTER USER '$REPLICATION_USER'@'%' IDENTIFIED BY '$REPLICATION_PASSWORD';
      GRANT REPLICATION SLAVE ON *.* TO '$REPLICATION_USER'@'%';
    "
    replica "
      CHANGE REPLICATION SOURCE TO
        SOURCE_HOST='db', SOURCE_PORT=3306, SOURCE_USER='$REPLICATION_USER',
        SOURCE_PASSWORD='$REPLICATION_PASSWORD', SOURCE_AUTO_POSITION=1,
        GET_SOURCE_PUBLIC_KEY=1;
      START REPLICA;
    "
elif ! printf '%s\n' "$status" | grep -q 'Source_Host: db$'; then
    echo 'Replica already has a different source. Existing configuration preserved.' >&2
    exit 1
elif ! printf '%s\n' "$status" | grep -q 'Replica_SQL_Running: Yes'; then
    replica "START REPLICA;"
fi

target=$(primary 'SELECT @@GLOBAL.gtid_executed' | tail -1)
for attempt in $(seq 1 30); do
    status=$(replica "SHOW REPLICA STATUS\G")
    if printf '%s\n' "$status" | grep -q 'Replica_IO_Running: Yes' &&
       printf '%s\n' "$status" | grep -q 'Replica_SQL_Running: Yes' &&
       [ "$(replica "SELECT GTID_SUBSET('$target', @@GLOBAL.gtid_executed)" | tail -1)" = 1 ]; then
        replica "SET GLOBAL super_read_only = ON;"
        echo 'Replica I/O and SQL threads are running.'
        exit 0
    fi
    sleep 2
done

echo 'Replication did not become ready.' >&2
printf '%s\n' "$status" | awk '/Replica_(IO|SQL)_Running:|Last_(IO|SQL)_Errno:/'
exit 1
