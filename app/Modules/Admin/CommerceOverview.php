<?php

namespace App\Modules\Admin;

use App\Modules\Notifications\Models\Notification;
use App\Modules\Orders\Models\Order;
use App\Modules\Products\Models\Product;
use App\Modules\Users\Models\User;
use Illuminate\Http\Request;

final class CommerceOverview
{
    public function overview(): array
    {
        $states = Order::query()->selectRaw('status, count(*) as count')
            ->groupBy('status')->pluck('count', 'status');
        $lowStock = Product::query()->where('status', Product::STATUS_ACTIVE)->where('stock', '<=', 5);

        return [
            'products' => Product::count(),
            'users' => User::count(),
            'orders' => $states->sum(),
            'completed' => (int) ($states[Order::STATUS_DELIVERED] ?? 0),
            'pending' => (int) ($states[Order::STATUS_PENDING] ?? 0),
            'cancelled' => (int) ($states[Order::STATUS_CANCELLED] ?? 0),
            'revenue' => (float) Order::query()->where('status', Order::STATUS_DELIVERED)->sum('total'),
            'low_stock_count' => (clone $lowStock)->count(),
            'low_stock' => $lowStock->orderBy('stock')->orderBy('id')->limit(8)->get(['id', 'name', 'stock']),
            'recent_orders' => Order::query()->latest('id')->with('user:id,name')
                ->limit(7)->get(['id', 'user_id', 'status', 'total', 'created_at', 'correlation_id']),
            'recent_notifications' => Notification::query()->latest('id')->limit(6)
                ->get(['id', 'title', 'message', 'created_at']),
        ];
    }

    public function users(Request $request): array
    {
        $search = $request->validate(['search' => ['nullable', 'string', 'max:80']])['search'] ?? null;

        return User::query()
            ->when($search, fn ($q, $term) => $q->where(fn ($q) => $q
                ->where('name', 'like', '%'.$term.'%')->orWhere('email', 'like', '%'.$term.'%')))
            ->orderByDesc('id')->paginate(15, ['id', 'name', 'email', 'role', 'created_at'])->toArray();
    }
}
