# Sellgar Order Service

Сервис заказа: неизменяемое соглашение о составе и цене, FSM оформления,
управление резервом Store и состоянием счёта. Payment интегрирует платёжного
провайдера; Cart хранит корзину. Order не копирует обновляемый каталог.

Рабочая ветка — `development`, выпуск — `master`.
Путь оформления: draft → подтверждение → резерв → ready → тестовая оплата processing → paid.
Публичный Client gateway и экраны Cart/Checkout/Order подключены. Банковского провайдера нет.
Управление менеджером реализуется отдельными командами; его rollout и проверки описаны ниже.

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
email и обязательный международный phone; возвращает объект `order` и `accessToken` персональной ссылки.
Этот ответ выдаётся только после подготовки выбранных строк Cart и полного резерва Store.
Долговечные шаги выполняются в подтверждении; worker продолжает их после сбоев.
При отказе или неизвестном результате ссылка не выдаётся: ошибка остаётся на оформлении.
Повтор с тем же commandId продолжает ту же операцию и читает актуальное состояние заказа.
Просмотр готового счёта и начало оплаты не проверяют свободные остатки повторно.
Pay принимает только scope, `orderUuid`, `commandId` и начинает отдельную попытку.

Snapshot/цены не меняются при новых проекциях. Срок draft отсутствует; счёт ready
имеет 24 часа. Deadline не продлевается после неудачной оплаты, processing не
истекает. После успешной оплаты сохраняется резерв, списания нет.

Контракт и evidence: [docs/checkout.md](docs/checkout.md).

## Управление заказами

`order.admin.getAll/getByUuid` дают список с limit/nextToken и карточку менеджера.
`reduce/cancel/fulfill/return/restock/refund` сохраняют причины и менеджера, проверяют
expectedVersion/commandId и исполняют внешние эффекты долговечно. Исходный JSON не меняется;
`management` показывает действующие количества, суммы и состояние денежных возвратов.
Финальное исполнение списывает только принятое количество. Физический приход возврата —
отдельная явная команда после согласованного возврата, а не следствие refund.

Обязателен `PAGINATION_TOKEN_SECRET` из Secret `order-pagination/token-secret`.
Новый management-контракт требует предварительного rollout Store/Payment, затем миграций
Order и обновлённых consumers. Без запроса публикации сервисы/VM не меняются.
Контракт: [docs/order-management-contract.md](docs/order-management-contract.md).
Исполнение и проверки: [docs/order-management.md](docs/order-management.md).

## Доставка

Docker targets `tests/application/migration`, Helm values и workflows подготовлены
по общему контракту `delivery-v0.7.0`. Unit-тесты блокируют сборку и раскатку.
Первый dev rollout оформления ранее выполнен; новые management-изменения требуют отдельной публикации.
Порядок подготовки и локальной проверки: [docs/deployment.md](docs/deployment.md).

## Внешний номер заказа

`externalUuid` — отдельный неизменный код вида `7K3M-9R2D`; колонка
`orders.external_uuid` имеет UNIQUE, NOT NULL и проверку алфавита Crockford Base32.
Код генерируется БД независимо от внутреннего UUID. Создание черновика повторяет
генерацию при коллизии (не более восьми попыток); повтор commandId возвращает тот же код.
Миграция `1796100000000` заполняет существующие заказы и сохранённые ответы команд,
не меняя соглашения, статусы, резервы или ключи персональных ссылок.

`order.getByExternalUuid` читает заказ по коду с обязательным owner/shop scope;
принимает любой регистр и запись без дефиса. `order.get`, команды и межсервисные
события продолжают использовать внутренний UUID. Admin-поиск поддерживает оба
идентификатора. Откат миграции запрещён, если уже существуют принятые заказы.
