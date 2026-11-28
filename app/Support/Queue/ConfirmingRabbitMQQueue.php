<?php

namespace App\Support\Queue;

use App\Support\Observability\Correlation;
use App\Support\Observability\EventLog;
use PhpAmqpLib\Channel\AMQPChannel;
use RuntimeException;
use VladimirYuldashev\LaravelQueueRabbitMQ\Queue\RabbitMQQueue;

class ConfirmingRabbitMQQueue extends RabbitMQQueue
{
    protected function createChannel(): AMQPChannel
    {
        $channel = parent::createChannel();
        $channel->confirm_select();
        $channel->set_return_listener(static function () {
            throw new RuntimeException('RabbitMQ returned an unroutable message.');
        });
        $channel->set_nack_handler(static function () {
            throw new RuntimeException('RabbitMQ rejected a published message.');
        });

        return $channel;
    }

    protected function publishBasic($msg, $exchange = '', $destination = '', $mandatory = false, $immediate = false, $ticket = null): void
    {
        parent::publishBasic($msg, $exchange, $destination, $mandatory, $immediate, $ticket);
        $this->getChannel()->wait_for_pending_acks_returns(5);
        $fields = ['queue' => $destination];
        if (Correlation::id() === null) {
            // A failed-job replay starts outside a request and carries its original context in the payload.
            $payload = json_decode($msg->getBody(), true);
            $id = Correlation::valid($payload['correlation_id'] ?? null);
            $order = $payload['order_id'] ?? null;
            if ($id !== null) {
                $fields['correlation_id'] = $id;
            }
            if (is_int($order) && $order > 0) {
                $fields['order_id'] = $order;
            }
        }

        EventLog::write('rabbitmq.message_published', $fields);
    }

    protected function batchPublish(): void
    {
        parent::batchPublish();
        $this->getChannel()->wait_for_pending_acks_returns(5);
    }
}
