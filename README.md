# Sellgar Order Service

Сервис заказа: неизменяемое соглашение о составе и цене, FSM оформления,
управление резервом Store и состоянием счёта. Payment интегрирует платёжного
провайдера; Cart хранит корзину. Order не копирует обновляемый каталог.

Рабочая ветка — `development`, выпуск — `master`.
Первый backend-этап реализован локально: draft → подтверждение → резерв → ready →
тестовая оплата processing → paid. Gateway и пользовательские экраны пока не подключены.

Правила разработки и границы: [AGENTS.md](AGENTS.md).

## Команды

Из `code/`: `yarn install --immutable`, `yarn build`, `yarn test --runInBand`,
`yarn test:integration`. Integration использует environment DB credentials либо
файл из `ORDER_TEST_ENV_FILE` и создаёт только случайную схему.
Для рабочего запуска `.env` по `code/.env.example`, собственная база Order,
`yarn migration:run`, затем `yarn start:dev`. Миграции не запускаются автоматически.

Внутренний RMQ: `order.draft.create`, `order.confirm`, `order.get`,
`order.getByAccessToken`, `order.pay`. Scope владельца задаёт доверенный gateway.
У команды UUID `commandId` стабилен при retry; состояние читается через get.
Draft создаётся из `{ownerUuid, shopUuid, cartUuid, items: [{recordUuid, quantity,
expectedItemVersion}]}` без цен от клиента. Подтверждение передаёт `orderUuid` и
email; возвращает объект `order` и `accessToken` персональной ссылки.
Pay принимает только scope, `orderUuid`, `commandId` и начинает отдельную попытку.

Snapshot/цены не меняются при новых проекциях. Срок draft отсутствует; счёт ready
имеет 24 часа. Deadline не продлевается после неудачной оплаты, processing не
истекает. После успешной оплаты сохраняется резерв, списания нет.

Контракт и evidence: [docs/checkout.md](docs/checkout.md).

## Доставка

Docker targets `tests/application/migration`, Helm values и workflows подготовлены
по общему контракту `delivery-v0.7.0`. Unit-тесты блокируют сборку и раскатку.
Доступы платформы/GitHub и первый dev rollout ещё не выполнены.
Порядок подготовки и локальной проверки: [docs/deployment.md](docs/deployment.md).
