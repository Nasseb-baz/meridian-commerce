<?php

return [
    'runner' => env('DEMO_RUNNER_URL', 'http://host.docker.internal:7316'),
    'prometheus' => 'http://prometheus:9090',
    'alertmanager' => 'http://alertmanager:9093',
    'loki' => 'http://loki:3100',
];
