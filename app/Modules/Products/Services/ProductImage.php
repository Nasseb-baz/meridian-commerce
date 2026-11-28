<?php

namespace App\Modules\Products\Services;

use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;
use RuntimeException;

final class ProductImage
{
    public const RULES = ['nullable', 'image', 'mimes:jpg,jpeg,png,webp', 'max:2048', 'dimensions:max_width=2048,max_height=2048'];

    public function store(UploadedFile $file): string
    {
        $image = @imagecreatefromstring($file->get());
        if ($image === false) {
            throw ValidationException::withMessages(['image' => 'The photo could not be decoded.']);
        }

        ob_start();
        try {
            $written = imagewebp($image, null, 85);
            $bytes = ob_get_contents();
        } finally {
            ob_end_clean();
            imagedestroy($image);
        }

        $path = 'products/'.Str::uuid().'.webp';
        if (! $written || ! $bytes || ! Storage::disk('public')->put($path, $bytes)) {
            throw new RuntimeException('Product photo could not be saved.');
        }

        return $path;
    }

    public function discard(?string $path): void
    {
        if ($path && preg_match('/\Aproducts\/[a-zA-Z0-9-]+\.(?:webp|png|jpe?g)\z/', $path)) {
            Storage::disk('public')->delete($path);
        }
    }
}
