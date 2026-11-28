<?php

namespace App\Modules\Orders\Http\Resources;

use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

class OrderResource extends JsonResource
{
    public function toArray(Request $request): array
    {
        return [
            'id' => $this->id,
            'user_id' => $this->user_id,
            'status' => $this->status,
            'total' => (float) $this->total,
            'correlation_id' => $this->correlation_id,
            'customer' => $this->whenLoaded('user', fn () => $this->user->only(['id', 'name', 'email'])),
            'created_at' => $this->created_at?->toIso8601String(),
            'items' => $this->whenLoaded('items', fn () => $this->items->map(fn ($item) => [
                'product_id' => $item->product_id,
                'product_name' => $item->relationLoaded('product') ? $item->product?->name : null,
                'quantity' => $item->quantity,
                'unit_price' => (float) $item->unit_price,
            ])),
        ];
    }
}
