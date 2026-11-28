<!doctype html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="referrer" content="same-origin">
    <meta name="reverb-key" content="{{ config('broadcasting.connections.reverb.key') }}">
    <meta name="theme-color" content="#16152a">
    <title>Meridian Commerce</title>
    @vite(['resources/css/app.css', 'resources/js/app.js'])
</head>
<body>
    <a class="skip" href="#content">Skip to content</a>
    <div id="commerce-app"><main class="startup">Loading Meridian Commerce…</main></div>
    <dialog id="dialog" aria-label="Details"></dialog>
    <div id="toasts" role="status" aria-live="polite"></div>
    <noscript>Meridian Commerce needs JavaScript to connect to the store.</noscript>
</body>
</html>
