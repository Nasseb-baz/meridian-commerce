<?php

namespace Tests\Support;

use App\Modules\Orders\Services\InventoryGrpc;
use App\Modules\Products\Models\Product;

trait InteractsWithInventory
{
    private function stockedProduct(int $stock): Product
    {
        $product = Product::factory()->create(['stock' => $stock]);
        app(InventoryGrpc::class)->set($product->id, $stock);

        return $product;
    }
}
