<?php

namespace App\Modules\Orders\Http\Controllers;

use App\Modules\Orders\Http\Resources\OrderResource;
use App\Modules\Orders\Models\Order;
use App\Modules\Orders\Services\OrderService;
use App\Support\Replication\ReadRouter;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Routing\Controller;
use Illuminate\Support\Facades\Gate;
use Illuminate\Validation\Rule;

class OrderController extends Controller
{
    public function __construct(
        private OrderService $orders,
        private ReadRouter $reads,
    ) {}

    /** Customers get their own orders; admins get all orders. */
    public function index(Request $request): JsonResponse
    {
        $data = $request->validate([
            'status' => ['nullable', Rule::in(Order::STATUSES)],
            'search' => ['nullable', 'string', 'max:80'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:50'],
        ]);

        $user = auth('api')->user();

        // Read: may be served by the replica (see ReadRouter for the consistency rule).
        $orders = Order::on($this->reads->readConnection())
            ->with('items')
            ->when($user->isAdmin(), fn ($q) => $q->with('user:id,name,email'))
            ->when(! $user->isAdmin(), fn ($q) => $q->where('user_id', $user->id))
            ->when($data['status'] ?? null, fn ($q, $status) => $q->where('status', $status))
            ->when($data['search'] ?? null, function ($q, $search) use ($user) {
                $id = ltrim($search, '#');
                if (ctype_digit($id)) {
                    return $q->whereKey($id);
                }

                return $user->isAdmin()
                    ? $q->whereHas('user', fn ($customer) => $customer
                        ->where('name', 'like', '%'.$search.'%')
                        ->orWhere('email', 'like', '%'.$search.'%'))
                    : $q->whereRaw('1 = 0');
            })
            ->latest('id')
            ->paginate($data['per_page'] ?? 10);

        return OrderResource::collection($orders)->response();
    }

    /** Customers only (route middleware role:customer). */
    public function store(Request $request): JsonResponse
    {
        $data = $request->validate([
            'items' => ['required', 'array', 'min:1', 'max:50'],
            'items.*.product_id' => ['required', 'integer', 'distinct', 'exists:products,id'],
            'items.*.quantity' => ['required', 'integer', 'min:1', 'max:100'],
        ]);

        $order = $this->orders->place(auth('api')->user(), $data['items']);

        return (new OrderResource($order->load('items.product:id,name')))->response()->setStatusCode(201);
    }

    /**
     * The id is looked up here instead of by route-model binding, so the read
     * can use the replica. The policy check is unchanged.
     */
    public function show(int $order): JsonResponse
    {
        $found = Order::on($this->reads->readConnection())
            ->with('items.product:id,name')
            ->when(auth('api')->user()->isAdmin(), fn ($q) => $q->with('user:id,name,email'))
            ->findOrFail($order);

        Gate::authorize('view', $found); // 403 if the order belongs to someone else

        return (new OrderResource($found))->response();
    }

    /** Admin only: policy check plus route middleware role:admin. */
    public function updateStatus(Request $request, Order $order): JsonResponse
    {
        Gate::authorize('updateStatus', $order);

        $data = $request->validate([
            'status' => ['required', Rule::in(Order::STATUSES)],
        ]);

        $order = $this->orders->changeStatus($order, $data['status']);

        return (new OrderResource($order->load('items.product:id,name', 'user:id,name,email')))->response();
    }
}
