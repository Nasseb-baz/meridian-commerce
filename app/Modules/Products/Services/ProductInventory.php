<?php

namespace App\Modules\Products\Services;

use App\Modules\Orders\Services\InventoryGrpc;
use App\Modules\Products\Models\Product;
use Illuminate\Support\Facades\DB;
use Throwable;

class ProductInventory
{
    public function __construct(
        private readonly InventoryGrpc $inventory,
        private readonly ProductCatalogCache $catalog,
        private readonly ProductImage $images,
    ) {}

    public function save(array $data, ?Product $product = null): Product
    {
        $priorStock = null;
        $stockChanged = false;
        $replacedImage = null;

        try {
            $saved = DB::transaction(function () use ($data, $product, &$priorStock, &$stockChanged, &$replacedImage) {
                $saved = $product === null
                    ? new Product()
                    : Product::query()->lockForUpdate()->findOrFail($product->id);

                if (array_key_exists('image_path', $data) && $saved->image_path !== $data['image_path']) {
                    $replacedImage = $saved->image_path;
                }
                $saved->fill($data)->saveQuietly();

                if (array_key_exists('stock', $data)) {
                    $priorStock = $this->inventory->get($saved->id);
                    $this->inventory->set($saved->id, (int) $data['stock']);
                    $stockChanged = true;
                }

                return $saved;
            });
        } catch (Throwable $exception) {
            if ($stockChanged && $product !== null) {
                try {
                    $this->inventory->set($product->id, $priorStock ?? 0);
                } catch (Throwable $compensationException) {
                    report($compensationException);
                }
            }

            throw $exception;
        }

        $this->catalog->invalidate();
        $this->images->discard($replacedImage);

        return $saved;
    }
}
