<?php

namespace App\Support\Observability;

final class Correlation
{
    public const HEADER_ATTRIBUTE = 'observability.correlation_id';

    private ?string $id = null;
    private ?int $orderId = null;

    public static function valid(mixed $value): ?string
    {
        return is_string($value) && strlen($value) === 36 &&
            preg_match('/\A[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\z/i', $value)
            ? $value : null;
    }

    public static function set(?string $id, ?int $orderId = null): void
    {
        $scope = app(self::class);
        $scope->id = self::valid($id);
        $scope->orderId = $orderId;
    }

    public static function order(int $orderId): void
    {
        app(self::class)->orderId = $orderId;
    }

    public static function id(): ?string
    {
        return app(self::class)->id;
    }

    public static function fields(): array
    {
        $scope = app(self::class);

        return array_filter([
            'correlation_id' => $scope->id,
            'order_id' => $scope->orderId,
        ], static fn (mixed $value): bool => $value !== null);
    }
}
