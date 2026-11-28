import { check } from 'k6';
import http from 'k6/http';
import ws from 'k6/ws';

const base = 'http://127.0.0.1:8000';
const channel = 'private-App.Models.User.' + __ENV.TEST_USER_ID;
const headers = { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: 'Bearer ' + __ENV.TEST_TOKEN };
export const options = { vus: 1, iterations: 1, thresholds: { checks: ['rate==1'] } };

export default function () {
  let received = false;
  const response = ws.connect('ws://127.0.0.1:8000/app/' + __ENV.TEST_REVERB_KEY + '?protocol=7&client=phase1&version=1', {}, (socket) => {
    socket.setTimeout(() => socket.close(), 20000);
    socket.on('message', (text) => {
      const message = JSON.parse(text);
      if (message.event === 'pusher:connection_established') {
        const socketId = JSON.parse(message.data).socket_id;
        const auth = http.post(base + '/api/broadcasting/auth', JSON.stringify({ socket_id: socketId, channel_name: channel }), { headers });
        const forbidden = http.post(base + '/api/broadcasting/auth', JSON.stringify({ socket_id: socketId, channel_name: 'private-admin.orders' }), { headers });
        check(forbidden, { 'customer cannot subscribe to admin orders': (res) => res.status === 403 });
        if (check(auth, { 'JWT authorizes the user channel': (res) => res.status === 200 })) {
          socket.send(JSON.stringify({ event: 'pusher:subscribe', data: { channel, auth: auth.json('auth') } }));
        } else {
          socket.close();
        }
      }
      if (message.event === 'pusher_internal:subscription_succeeded') {
        const order = http.post(base + '/api/v1/orders', JSON.stringify({ items: [{ product_id: Number(__ENV.TEST_PRODUCT), quantity: 1 }] }), { headers });
        check(order, { 'real order accepted': (res) => res.status === 201 });
      }
      if (message.event === 'notification.created' && message.channel === channel) {
        received = true;
        socket.close();
      }
    });
  });
  check(response, { 'WebSocket upgrades through HAProxy': (res) => res && res.status === 101 });
  check(received, { 'RabbitMQ worker notification reached the WebSocket': (value) => value });
}
