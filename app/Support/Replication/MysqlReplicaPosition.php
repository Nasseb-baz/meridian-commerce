<?php

namespace App\Support\Replication;

use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;

/**
 * MySQL implementation of ReplicaPosition using GTIDs.
 *
 * - @@GLOBAL.gtid_executed on the primary lists every transaction the primary has committed.
 * - GTID_SUBSET(set, @@GLOBAL.gtid_executed) checks whether all those transactions
 *   have been executed on the replica without waiting for it to catch up.
 */
class MysqlReplicaPosition implements ReplicaPosition
{
    public function primaryExecuted(): string
    {
        return (string) DB::connection()
            ->selectOne('SELECT @@GLOBAL.gtid_executed AS gtid')
            ->gtid;
    }

    public function replicaHasExecuted(string $gtidSet): bool
    {
        try {
            $row = DB::connection(ReadRouter::REPLICA)->selectOne(
                'SELECT GTID_SUBSET(?, @@GLOBAL.gtid_executed) AS caught_up',
                [$gtidSet]
            );
        } catch (QueryException $e) {
            // Replica down, or the server has no GTID functions (for example MariaDB): read the primary.
            report($e);

            return false;
        }

        return (int) $row->caught_up === 1;
    }
}
