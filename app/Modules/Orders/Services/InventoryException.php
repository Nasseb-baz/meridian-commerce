<?php

namespace App\Modules\Orders\Services;

use RuntimeException;

class InventoryException extends RuntimeException
{
    public function __construct(public readonly int $grpcCode)
    {
        parent::__construct("Inventory RPC failed with status {$grpcCode}.");
    }
}
