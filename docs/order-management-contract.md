# Контракт реализации управления заказами

Задача разрешена пользователем 28 ноября 2026 года. Рабочая ветка — `development`.
Автоматические commit/push и изменения dev VM не выполняются. Исходники были
чистыми перед началом этапа.

## Правила

- Исходный `snapshot` и согласованные цены за единицу неизменяемы. Уменьшение состава,
  отмена, исполнение и возвраты сохраняются отдельно с `actorUuid`, `reason`, `commandId`.
- Все аутентифицированные сотрудники, допущенные к Admin, могут управлять заказами
  и возвратами: это разрешено пользователем. Admin gateway берёт `actorUuid` из
  проверенного `request.user.uuid`, а не из HTTP body.
- Изменения требуют `expectedVersion` и `commandId`; повтор использует тот же `commandId`.
- Пока начальная оплата имеет статус `processing`, корректировка и отмена дают 409.
- До исполнения количества можно только уменьшать. Полная отмена освобождает
  оставшийся резерв. Уменьшение оплаченного состава запускает возврат разницы.
- Итоговое исполнение фиксирует принятые количества. Отказанные единицы отменяются,
  освобождаются из резерва и возвращаются деньгами по согласованной цене.
  Store списывает только принятые единицы.
- После исполнения `return` фиксирует возвращаемые количества и запускает
  соответствующий денежный возврат. Физический приход — отдельное явное действие,
  а не следствие успешного возврата денег. Нельзя вернуть или принять обратно
  больше выданного количества.
- Эффекты Store и Payment используют долговечные сохранённые шаги и стабильные
  UUID команд. Сетевая ошибка не означает отказ. Состояние и outbox атомарны
  в границах каждого владельца.
- Обработкой платежей и возвратов управляет сервер; тестовые возвраты завершаются
  примерно через 10 секунд. Нет публичных test-result endpoints, произвольных
  клиентских сумм или ручного редактирования БД.
- Представление заказа покупателю содержит действующие состав, суммы и состояние
  денежного возврата, но не UUID сотрудников, внутренние причины, технические
  снимки операций или хеш доступа.

## Общий контракт чтения

Существующие поля `OrderEntity` сохраняются. Добавляется `management`; каждая
entity находится в отдельном файле:

```text
{
  items: [{ recordUuid, quantity, subtotal, cancelledQuantity, fulfilledQuantity,
            returnedQuantity, restockedQuantity }],
  currentTotal: decimalString,
  paidAmount: decimalString,
  refundedAmount: decimalString,
  refundPendingAmount: decimalString,
  refundDueAmount: decimalString,
  inProcess: boolean
}
```

`quantity` — исходное количество за вычетом отмен до исполнения, включая отказ
при окончательной передаче товара. `returnedQuantity` — согласованный возврат
после исполнения; `restockedQuantity` — физически полученное обратно количество.
`currentTotal` исключает отменённые и согласованные к возврату единицы по исходным
ценам. Денежные строки имеют два знака после десятичной точки.

`subtotal` — действующая сумма строки по исходной цене после отмен и согласованных
возвратов; UI не рассчитывает её. Денежный возврат остаётся ожидающим до
подтверждения Payment. При его ошибке `refundDueAmount` остаётся видимой.
Старые заказы мигрируют с нулевыми корректировками; `phone=null` по-прежнему допустим
для ранее принятых заказов.

Административная карточка дополнительно содержит:

```text
operations: [{ uuid, kind, status, actorUuid, reason, amount,
               items: [{recordUuid, quantity}], createdAt, updatedAt, failureCode }]
```

Виды операций: `reduce/cancel/fulfill/return/restock/refund`.
Состояния операции: `processing/completed/failed`.
Основная FSM Order дополняется состояниями `cancelled/completed`.
Публичный gateway исключает `operations`, но валидирует и передаёт `management`.

В истории `reduce/cancel` количества означают исключённую дельту; у `fulfill` —
фактически принятое количество; у `return/restock` — дельту возврата или прихода.
У `refund` список `items` пуст, а `amount` содержит рассчитанную сумму к возврату.

## Команды и HTTP

- `order.admin.getAll`: необязательные `shopUuid/status/search`, `limit/nextToken`;
  ответ `{items: OrderEntity[], meta:{nextToken:string|null}}`, без count/offset.
- `order.admin.getByUuid`: `{orderUuid}` → `OrderEntity` с `operations`.
- `order.admin.reduce`: общие поля и `items:[{recordUuid,quantity}]` с целевыми количествами.
- `order.admin.cancel`: общие поля; отменяет все ещё не исполненные единицы.
- `order.admin.fulfill`: общие поля и `items:[{recordUuid,quantity}]` с принятыми
  количествами для каждой оставшейся ненулевой строки, включая 0 при отказе.
- `order.admin.return`: общие поля и `items:[{recordUuid,quantity}]` с положительными
  дельтами возврата после исполнения.
- `order.admin.restock`: общие поля и `items:[{recordUuid,quantity}]` с положительными
  дельтами физического прихода из ранее согласованных и ещё не полученных возвратов.
- `order.admin.refund`: общие поля; повторяет возврат `refundDueAmount`.
  HTTP-запрос не содержит суммы.

Общие поля: `{orderUuid,commandId,expectedVersion,reason,actorUuid}`.
HTTP: `/v1/orders`, `/:uuid`, POST
`/:uuid/reduce|cancel|fulfill|return|restock|refund`. Gateway добавляет `orderUuid`
и `actorUuid`. Все изменяющие команды возвращают административную карточку;
операция может ещё иметь статус `processing`. Запросы доступны аутентифицированному
Admin; сессия покупателя и персональная ссылка не дают к ним доступа.

Команды Payment:

- `payment.refund`: `{commandId,refundUuid,paymentUuid,orderUuid,amount,currencyCode}`.
- `payment.refund.get`: `{refundUuid,paymentUuid,orderUuid}`.

Сущность возврата:
`{uuid,paymentUuid,orderUuid,amount,currencyCode,status,provider,providerReference,version}`.
Состояния: `processing/succeeded/failed`.
Новые события: `payment.refund.succeeded|failed`, `aggregateType=refund`;
в `payload` входят `refundUuid,paymentUuid,orderUuid,amount,currencyCode,status,provider`.
Исходный платёж блокируется при проверке суммы: успешные и ожидающие возвраты
вместе не могут превышать успешную сумму исходной оплаты.

## Проверка и раскатка

Бизнес-тесты и integration в случайных схемах проверяют отмену `ready`, уменьшение
`ready` с последующей оплатой новой суммы, оплаченное уменьшение с refund,
окончательное принятие/отказ, возврат после исполнения и отдельный физический
приход, устаревшую версию, повтор команды, конкурирующие изменения, запрет двойного
возврата и превышения количеств, долговечное восстановление и неизменность snapshot.

Проверяются сборки затронутых сервисов/gateways, FE typecheck и бизнес-тесты,
изолированный RMQ/HTTP smoke, затем список/карточка/действия менеджера во внутреннем
браузере и результат у покупателя. UI-компонентные тесты не добавляются.
Используются kit, CSS Modules, framework loaders/Collector/Revalidate.

Rollout требует совместимых Store и Payment перед Order, миграций до соответствующих
приложений и готовности всех их экземпляров до публикации новых gateways/UI.
Приложению Order требуется отдельный Secret `order-pagination`, ключ `token-secret`,
передаваемый как `PAGINATION_TOKEN_SECRET` с длиной не менее 32 символов.
Helm содержит ссылку; создание Secret и изменение VM в этот этап не входят.
Подробности и ограничения обратных миграций:
[order-management.md](order-management.md).
