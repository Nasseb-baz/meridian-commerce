<?php

namespace App\Console\Commands;

use App\Modules\Orders\Models\Order;
use App\Modules\Orders\Services\InventoryGrpc;
use App\Modules\Orders\Services\OrderService;
use App\Modules\Products\Models\Product;
use App\Modules\Products\Services\ProductInventory;
use App\Modules\Users\Models\User;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Storage;

class DemoSeed extends Command
{
    protected $signature = 'demo:seed';
    protected $description = 'Create a small dataset in the local demo environment';

    public function handle(ProductInventory $products, InventoryGrpc $inventory, OrderService $orders): int
    {
        if (! app()->environment('local')) {
            $this->error('Demo data is available only in the local environment.');

            return self::FAILURE;
        }

        $adminPassword = config('services.demo.admin_password');
        $customerPassword = config('services.demo.customer_password');
        if (! $adminPassword || ! $customerPassword) {
            $this->error('Run scripts/local-env.sh to initialize demo credentials.');

            return self::FAILURE;
        }

        User::unguarded(function () use ($adminPassword) {
            User::query()->firstOrCreate(['email' => 'admin@demo.com'], [
                'name' => 'Store Admin',
                'password' => $adminPassword,
                'role' => User::ROLE_ADMIN,
            ]);
        });
        $customer = User::query()->firstOrCreate(['email' => 'customer@demo.com'], [
            'name' => 'Demo Customer',
            'password' => $customerPassword,
        ]);

        $catalog = [
            ['Classic T-Shirt', 'Soft combed cotton and a relaxed, everyday fit.', 'Fashion', 19.99, 40, 't-shirt'],
            ['Running Sneakers', 'A cushioned everyday runner with breathable mesh and a grippy sole.', 'Fashion', 79.50, 25, 'sneakers'],
            ['Leather Backpack', 'Full-grain leather with a padded laptop sleeve and adjustable straps.', 'Fashion', 54.00, 18, 'backpack'],
            ['Wireless Headphones', 'Soft-touch wireless headphones with a lightweight adjustable headband.', 'Tech', 89.99, 20, 'headphones'],
            ['Smart Watch', 'Watch with fitness tracking', 'Tech', 119.00, 15],
            ['Bluetooth Speaker', 'Portable speaker', 'Tech', 39.99, 30],
            ['Desk Lamp', 'An adjustable LED task lamp with a warm, focused pool of light.', 'Home', 24.50, 22, 'lamp'],
            ['Ceramic Coffee Mug', 'A glazed stoneware mug with a comfortable handle and a satin finish.', 'Home', 12.00, 50, 'mug'],
            ['Classic Sunglasses', 'Sunglasses with UV protection', 'Accessories', 29.99, 35],
            ['Travel Suitcase', 'Wheeled suitcase', 'Accessories', 99.00, 12],
        ];

        $productIds = [];
        foreach ($catalog as $entry) {
            [$name, $description, $category, $price, $stock] = $entry;
            $photo = $entry[5] ?? null;
            $product = Product::query()->where('name', $name)->where('category', $category)->first();

            if ($product === null) {
                $product = $products->save(compact('name', 'description', 'category', 'price', 'stock') + ['status' => Product::STATUS_ACTIVE]);
            } elseif ($inventory->get($product->id) === null) {
                $product = $products->save(['stock' => $product->stock], $product);
            }

            if ($photo) {
                $path = 'demo-catalog/'.$photo.'.jpg';
                if ($product->image_path === null || $product->image_path === $path) {
                    $disk = Storage::disk('public');
                    $image = file_get_contents(public_path('catalog/'.$photo.'.jpg'));
                    if (($disk->get($path) === $image || $disk->put($path, $image)) && ! $product->image_path) {
                        $product->update(['image_path' => $path, 'description' => $description]);
                    }
                }
            }
            $productIds[$name] = $product->id;
        }

        if (Order::query()->where('user_id', $customer->id)->doesntExist()) {
            $orders->place($customer, [
                ['product_id' => $productIds['Wireless Headphones'], 'quantity' => 1],
                ['product_id' => $productIds['Ceramic Coffee Mug'], 'quantity' => 2],
            ]);
            $delivered = $orders->place($customer, [
                ['product_id' => $productIds['Classic T-Shirt'], 'quantity' => 2],
                ['product_id' => $productIds['Leather Backpack'], 'quantity' => 1],
            ]);
            $orders->changeStatus($delivered, Order::STATUS_DELIVERED);
        }

        $this->info('Demo catalog and accounts are ready. Orders produce local mail and notifications.');

        return self::SUCCESS;
    }
}
