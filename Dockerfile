FROM node:22-bookworm-slim AS assets
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --no-audit
COPY vite.config.js ./
COPY resources ./resources
RUN npm run build

FROM clegginabox/php-grpc:8.2-apache@sha256:ec5d9b1efd18b043d0eedd975a7915bc3abcdaf63146a6b46cf898e33093849b
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
    $PHPIZE_DEPS curl unzip libzip-dev libpng-dev libonig-dev libjpeg62-turbo-dev libwebp-dev \
 && docker-php-ext-configure gd --with-jpeg --with-webp \
 && docker-php-ext-install -j"$(nproc)" pdo_mysql mbstring zip gd bcmath pcntl sockets \
 && pecl install redis-6.2.0 \
 && docker-php-ext-enable redis \
 && rm -rf /var/lib/apt/lists/* \
 && printf 'zend.exception_ignore_args=On\n' > /usr/local/etc/php/conf.d/local-errors.ini
COPY --from=composer:2 /usr/bin/composer /usr/bin/composer

ENV APACHE_DOCUMENT_ROOT=/var/www/html/public
RUN sed -ri -e 's!/var/www/html!${APACHE_DOCUMENT_ROOT}!g' /etc/apache2/sites-available/*.conf \
 && printf '<Directory /var/www/html/public>\n  AllowOverride All\n  Require all granted\n</Directory>\n' > /etc/apache2/conf-available/commerce.conf \
 && sed -ri 's/ combined$/ "%m %>s %D"/' /etc/apache2/sites-available/*.conf \
 && a2enmod rewrite \
 && a2enconf commerce

WORKDIR /var/www/html
COPY composer.json composer.lock ./
RUN composer install --prefer-dist --no-scripts --no-autoloader --no-interaction --no-progress
COPY . .
COPY --from=assets /build/public/build ./public/build
RUN composer dump-autoload --optimize --no-interaction \
 && mkdir -p storage/app/public storage/framework/cache/data storage/framework/sessions storage/framework/views storage/logs \
 && ln -sfn /var/www/html/storage/app/public public/storage \
 && chown -R www-data:www-data storage bootstrap/cache

EXPOSE 80
