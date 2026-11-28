<?php

namespace Tests;

use Illuminate\Foundation\Testing\TestCase as BaseTestCase;
use RuntimeException;

abstract class TestCase extends BaseTestCase
{
    public function createApplication()
    {
        $app = parent::createApplication();
        $config = $app['config'];

        if (! $app->environment('testing') ||
            $config->get('database.default') !== 'sqlite' ||
            $config->get('database.connections.sqlite.database') !== ':memory:' ||
            $config->get('services.inventory.host') !== 'inventory-test:50051') {
            throw new RuntimeException('Run the tests with make test. The suite requires isolated SQLite and gRPC.');
        }

        return $app;
    }
}
