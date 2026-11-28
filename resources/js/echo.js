
import Echo from 'laravel-echo';
import Pusher from 'pusher-js';

window.Pusher = Pusher;

const reverbKey = document.querySelector('meta[name="reverb-key"]')?.content;

if (reverbKey) window.Echo = new Echo({
    broadcaster: 'reverb',

    key: reverbKey,

    wsHost: window.location.hostname,
    wsPort: Number(window.location.port || (window.location.protocol === "https:" ? 443 : 80)),
    wssPort: Number(window.location.port || (window.location.protocol === "https:" ? 443 : 80)),

    forceTLS: window.location.protocol === "https:",
    enabledTransports: ['ws', 'wss'],

    authEndpoint: '/api/broadcasting/auth',

    auth: {
        headers: {
            Accept: 'application/json',
        },
    },

    authorizer: (channel) => ({
        authorize: (socketId, callback) => {
            const token = sessionStorage.getItem('dc_jwt');

            if (!token) {
                callback(true, new Error('JWT token not found'));
                return;
            }

            fetch('/api/broadcasting/auth', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Accept': 'application/json',
                    'Authorization': `Bearer ${token}`,
                },
                body: JSON.stringify({
                    socket_id: socketId,
                    channel_name: channel.name,
                }),
            })
                .then(async (response) => {
                    const data = await response.json();

                    if (!response.ok) {
                        throw new Error(
                            data.message || `Authorization failed: ${response.status}`
                        );
                    }

                    callback(false, data);
                })
                .catch((error) => {
                    console.error('Broadcast authorization failed:', error);
                    callback(true, error);
                });
        },
    }),
});
