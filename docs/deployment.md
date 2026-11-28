# Подготовка Order к доставке

Task contract, 2026-11-28: подготовить репозиторий к существующей Helm CI-доставке
по образцу Cart, проверить образы и манифесты. Публикация, настройка GitHub доступов
и применение ресурсов в dev не выполняются в этом этапе.

## Артефакты

- Корневой Dockerfile: `tests`, `application`, `migration`; Node 24 с тем же
  закреплённым digest, что у действующих сервисов. Yarn lockfile — immutable.
- Unit target собирает только библиотеку outbox и проверяет бизнес-логику до
  сборки приложения. PostgreSQL integration остаётся отдельной проверкой.
- Runtime содержит production-зависимости и собранный outbox, работает от UID 1000.
  В application отсутствуют migration CLI entrypoint и миграции; migration image
  запускает явные TypeORM-миграции, без автозапуска в приложении.
- Workflows `ci.yml`, `checks.yml`, `production.yml` используют общий
  `delivery-v0.7.0`: unit → build → publish → migrate → deploy. Ошибка unit
  блокирует build. Development push доставляет dev; PR не запускает доставку.
  Production продвигает проверенные digest вручную из master, без пересборки.
- `helm/values.app.yaml` хранит Secret refs и параметры runtime. Dev ConfigMap
  монтируется как `/app/.env`. HTTP/Service 8080, внутренний `/health`, без Ingress.
  Readiness проверяет БД и оба RMQ consumer. Один экземпляр, read-only filesystem,
  без Kubernetes API token. Приложением управляет Helm CI, отдельного Argo
  Application для него нет.

## Конфигурация dev

База/роль `order_srv`, Secret `order-database` с `username`/`password`.
RabbitMQ credentials — существующий `rabbitmq-default-user`, image pull — `ghcr-pull`.
Пароли не помещаются в ConfigMap, образы или Git.

Очереди: `order_srv.command.queue`, `order_srv.event.queue`; exchange
`event.exchange`. Команды соседей направляются в существующие
`cart_srv.command.queue`, `store_srv.command.queue` и `payment_srv.command.queue`.
Worker включён. Отдельный Service для worker/outbox не создаётся.

До публикации CI подготовить платформу, дать репозиторию доступ к существующему
общему runner и проверить checkout submodules/GHCR. Порядок в infrastructure:
`docs/checkout-services.md`. Сначала должны быть доставлены изменения Store
(резервы) и Cart (preview/get и completion envelope), затем новые сервисы.
Gateway и пользовательские экраны оформления остаются отдельным этапом.

Prod values оставлены незаполненными по образцу действующих backend-сервисов.
Prod rollout требует отдельной конфигурации и доступа; dev credentials туда
не подставляются. Отдельного runner на Order не создавать.

## Локальная проверка

Из корня репозитория:

```bash
docker build --platform linux/amd64 --target tests .
docker build --platform linux/amd64 --target application -t sellgar-order-deploy:application .
docker build --platform linux/amd64 --target migration -t sellgar-order-deploy:migration .
```

Из корня workspace: `node agent/scripts/smoke-checkout-images.cjs` проверяет
новые images в приватной Docker-сети с временными БД/брокером, без портов хоста
и рабочих volumes. Это ручная проверка deploy artifacts, не компонентная CI job.
Полный бизнес-путь отдельно проверяет `agent/scripts/smoke-order-checkout.cjs`.

Проверено 2026-11-28: Docker tests (32 unit) и оба deploy images собираются;
actionlint, Helm strict lint и application/migration render успешны. Image smoke
подтвердил миграцию и повтор от non-superuser, outbox в production dependencies,
non-root/read-only запуск, health 200 и переход в 503 после отключения брокера.
Незаполненные prod values отвергаются schema validation. Dev rollout не выполнялся.
