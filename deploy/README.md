# VPS / Deploy Manager

1. Создать DNS A-запись для отдельного поддомена на IP VPS. Не менять существующий домен Calendar Ops.
2. Установить конфигурацию meeting-room-booking.toml в /etc/deploy-manager/projects/meeting-room-booking.toml с владельцем root:deploy и режимом 640.
3. Выполнить sudo -u deploy deploy-manager init meeting-room-booking.
4. Настроить отдельный Nginx server block по nginx.conf.example, заменить booking.example.com, проверить nginx -t и настроить HTTPS. Не менять конфигурацию calendar-ops.
5. В GitHub Actions создать environment booking-demo с SSH secrets DEPLOY_HOST, DEPLOY_USER, DEPLOY_SSH_KEY, DEPLOY_KNOWN_HOSTS. Использовать отдельный ключ с минимальными правами и проверенный host key.
6. Установить repository variable BOOKING_DEPLOY_ENABLED=true только после настройки VPS. Выполнить новый push в feature/meeting-room-booking (workflow_dispatch доступен только если workflow также существует в default branch, которую мы намеренно не меняем). Slug задан явно. Сборка загружается в отдельный incoming и deploy-manager переключает только meeting-room-booking/current.
7. Проверить публичный URL, затем добавить healthcheck_url в TOML и ссылку на демо в README.

Автодеплой заблокирован до установки BOOKING_DEPLOY_ENABLED=true. Никаких общих .env/SQLite/портов с основным календарём нет.
