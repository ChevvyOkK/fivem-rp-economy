<div align="center">

# fivem-rp-economy

**Ресурс экономики для FiveM: наличные, банк, предметы и передачи, которые нельзя задюпать.**

[![CI](https://github.com/ChevvyOkK/fivem-rp-economy/actions/workflows/ci.yml/badge.svg)](https://github.com/ChevvyOkK/fivem-rp-economy/actions/workflows/ci.yml)
![Node.js](https://img.shields.io/badge/Node.js-16%20server%20%7C%2022%20dev-339933?logo=nodedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6?logo=typescript&logoColor=white)
![MariaDB](https://img.shields.io/badge/MariaDB-11.4-003545?logo=mariadb&logoColor=white)
![oxmysql](https://img.shields.io/badge/oxmysql-transactions-2a2a2a)
![Lua](https://img.shields.io/badge/Lua-exports-2c2d72?logo=lua&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)

</div>

Ресурс экономики для FiveM на TypeScript: наличные, банк, предметы и передачи между игроками, которые нельзя задюпать. Не привязан к ESX или QBCore: другие ресурсы (работы, магазины) пользуются им через exports, в том числе из Lua. В комплекте пример магазина на Lua.

Главная задача — целостность. Деньги и предметы не появляются из ниоткуда, даже когда модифицированный клиент шлёт двадцать запросов одновременно. Это проверяют тесты на настоящей MariaDB.

## Кратко

- **Целостность важнее всего.** Каждая операция с деньгами или предметами идёт одной транзакцией: блокировка строк по возрастанию id, условный `UPDATE`, запись в журнал `economy_ledger`.
- **Схема как последний рубеж:** `INT UNSIGNED`, `CHECK` на размер стека, внешние ключи.
- **35 юнит-тестов и 17 интеграционных** на MariaDB 11.4 в GitHub Actions: 20 одновременных переводов, встречные переводы без дедлока, откат покупки.
- **Работает из Lua.** Exports с колбэком вместо Promise, без привязки к ESX и QBCore; пример магазина в `examples/lua-shop`.
- **Найден и обойдён подвох oxmysql:** исключение в `startTransaction` проглатывается и выглядит как бизнес-отказ. Адаптер различает эти случаи.

## Содержание

- [Возможности](#возможности)
- [Архитектура](#архитектура)
- [Как защищено от дюпа](#как-защищено-от-дюпа)
- [Использование из других ресурсов](#использование-из-других-ресурсов)
- [Установка на сервер](#установка-на-сервер)
- [Тесты и разработка](#тесты-и-разработка)
- [Структура проекта](#структура-проекта)
- [Документация](#документация)
- [Связанные проекты](#связанные-проекты)
- [Лицензия](#лицензия)

## Возможности

|        |                                                                          |
| ------ | ------------------------------------------------------------------------ |
| Сервер | TypeScript → один `dist/server.js` (esbuild), FXServer на Node 16        |
| Клиент | HUD баланса на нативах GTA (`dist/client.js`, 1 KB)                      |
| База   | MariaDB / MySQL через [oxmysql](https://github.com/overextended/oxmysql) |
| Пример | `examples/lua-shop` — магазин на Lua, вызывающий exports                 |
| Тесты  | Vitest: unit-тесты правил и интеграционные тесты SQL на MariaDB в CI     |

Команды игрока:

| Команда                         | Что делает                                                                   |
| ------------------------------- | ---------------------------------------------------------------------------- |
| `/pay [id] [сумма]`             | передать наличные; игрок должен стоять рядом (координаты берутся на сервере) |
| `/transfer [id] [сумма]`        | банковский перевод игроку в сети                                             |
| `/give [id] [предмет] [кол-во]` | передать предмет рядом стоящему игроку                                       |
| `/inventory`                    | показать инвентарь                                                           |

## Архитектура

```mermaid
flowchart TB
  client["Клиент: HUD, команды чата"] -- "net events, команды" --> events
  lua["Другие ресурсы (Lua, JS, C#)"] -- "exports + callback" --> events
  subgraph resource["fivem-rp-economy (сервер)"]
    events["economy.events.ts<br/>guard: rate limit, проверка аргументов"]
    service["economy.service.ts<br/>правила: суммы, предметы, кто онлайн"]
    repo["economy.repository.ts<br/>SQL, транзакции, блокировки"]
    events --> service --> repo
  end
  repo -- "oxmysql startTransaction" --> db[("MariaDB")]
```

- **events** — единственное место, где появляется ввод клиента. Каждое событие проходит через `onNetGuarded`: лимит частоты на игрока, точная проверка числа и типов аргументов, затем обработчик с `source`, который выставляет сам FXServer.
- **service** — правила без FiveM и SQL: сумма — целое от 1 до 1 000 000, предмет есть в каталоге, игрок загружен. Тестируется за миллисекунды с хранилищем в памяти.
- **repository** — SQL. Каждая операция с деньгами или предметами идёт одной транзакцией.

## Как защищено от дюпа

Каждая операция:

1. блокирует строки игроков (`SELECT ... FOR UPDATE`) всегда в порядке возрастания id — встречные переводы A→B и B→A не создают дедлок;
2. списывает условным UPDATE: `UPDATE ... SET cash = cash - ? WHERE id = ? AND cash >= ?`. Проверка и запись — один оператор, поэтому два параллельных запроса не могут оба увидеть «денег хватает»;
3. пишет строку в `economy_ledger` в той же транзакции.

Последний рубеж — схема: `INT UNSIGNED` не даёт уйти в минус, `CHECK (count BETWEEN 1 AND 1000)` не даёт пустых и переполненных стеков, внешние ключи не дают предметов без владельца.

Интеграционные тесты проверяют это на MariaDB 11.4:

- 20 одновременных переводов по $100 с баланса $500 → проходят ровно 5, баланс 0;
- 20 встречных переводов одновременно → без дедлоков, сумма денег не изменилась;
- 10 одновременных передач предмета из стека в 5 штук → получатель получает ровно 5;
- покупка, когда предмет не помещается в инвентарь → деньги остаются у игрока;
- после каждого теста сумма по журналу равна балансу для каждого игрока и счёта.

### Транзакции через oxmysql

oxmysql даёт два вида транзакций. `transaction([...])` выполняет заранее известный список запросов, а здесь нужно читать и решать по ходу: «списание прошло? тогда кладём предмет». Поэтому используется `startTransaction(cb)`: одно соединение на весь колбэк, `return false` откатывает.

Есть подвох, найденный в исходниках oxmysql: исключение внутри колбэка логируется, проглатывается, и вызов возвращает `false` — так же, как бизнес-отказ. Без обработки неудачная из-за ошибки базы покупка выглядела бы для кода как «недостаточно денег». Адаптер `src/server/core/sql.ts` различает эти случаи и превращает необъяснённый `false` обратно в ошибку.

SQL проверяется на MariaDB через адаптер на mysql2 с той же семантикой (одно соединение, READ COMMITTED, откат на `false` и на ошибке). Так в тестах работает тот же код репозитория, что и в FXServer.

## Использование из других ресурсов

Все exports принимают последним аргументом колбэк и возвращают в него `{ ok = true, value = ... }` или `{ ok = false, error = '...' }`. Колбэк, а не Promise: так exports работают из Lua и C#, где JS-промис через границу рантайма надёжно не дождаться.

```lua
-- examples/lua-shop/server.lua
exports['fivem-rp-economy']:purchase(source, 'cash', total, item, count, function(result)
  if result.ok then
    notify(source, ('Куплено: %s × %d за $%d'):format(item, count, total))
  end
end)
```

<details>
<summary>Таблица exports и коды ошибок</summary>

| Export                     | Аргументы                                                                                        |
| -------------------------- | ------------------------------------------------------------------------------------------------ |
| `getBalance`               | `src, cb`                                                                                        |
| `addMoney` / `removeMoney` | `src, 'cash' \| 'bank', amount, reason, cb` — `reason` пишется в журнал (`job_delivery`, `fine`) |
| `addItem` / `removeItem`   | `src, item, count, cb`                                                                           |
| `purchase`                 | `src, 'cash' \| 'bank', price, item, count, cb` — деньги и предмет одной транзакцией             |

Ошибки: `not_loaded`, `invalid_amount`, `invalid_item`, `invalid_count`, `invalid_reason`, `invalid_account`, `insufficient_funds`, `not_enough_items`, `item_limit`.

</details>

## Установка на сервер

1. Установить [oxmysql](https://github.com/overextended/oxmysql/releases) и указать базу в `server.cfg`:
   ```cfg
   set mysql_connection_string "mysql://user:password@localhost/fivem?charset=utf8mb4"
   ensure oxmysql
   ```
2. Импортировать `sql/install.sql` в эту базу.
3. Собрать ресурс и положить папку в `resources/`:
   ```bash
   npm ci
   npm run build
   ```
4. В `server.cfg`:
   ```cfg
   ensure fivem-rp-economy
   ensure lua-shop   # необязательно, пример
   ```

Для `/pay` и `/give` нужен OneSync (включён по умолчанию): дистанция между игроками считается по серверным координатам.

## Тесты и разработка

```bash
npm ci
npm run lint && npm run typecheck && npm test && npm run build
```

Интеграционные тесты (нужен Docker или своя MariaDB):

```bash
docker compose up -d
cp .env.example .env
npm run test:integration
```

В CI оба набора идут на каждый push: проверки и unit-тесты в одном job, интеграционные тесты в другом, с MariaDB 11.4 в service-контейнере.

## Структура проекта

<details>
<summary>Папки и файлы</summary>

```
src/
  shared/catalog.ts            предметы, лимиты, имена событий (сервер и клиент)
  server/
    core/sql.ts                интерфейс БД и адаптер oxmysql
    core/guard.ts              onNetGuarded, команды игрока, лог подозрительного
    core/validation.ts         проверка аргументов событий и команд
    core/rate-limit.ts         лимит частоты на игрока
    economy/economy.events.ts  события, команды, exports
    economy/economy.service.ts правила
    economy/economy.repository.ts SQL
  client/index.ts              HUD баланса
sql/install.sql                схема
examples/lua-shop/             пример ресурса на Lua
tests/                         unit-тесты; tests/integration — на MariaDB
docs/security.md               модель угроз
docs/interview-notes.md        вопросы и ответы по решениям
```

</details>

## Документация

- [docs/security.md](docs/security.md): модель угроз и что именно защищено.
- [docs/interview-notes.md](docs/interview-notes.md): вопросы и ответы по принятым решениям.

## Связанные проекты

- [ragemp-rp-server](https://github.com/ChevvyOkK/ragemp-rp-server): та же защита экономики (журнал, блокировки, тесты на MariaDB) в полном ролевом сервере для RAGE MP.
- [ragemp-discord-bridge](https://github.com/ChevvyOkK/ragemp-discord-bridge): Discord-бот для RP-сервера через RabbitMQ.
- [menyoo-map-converter](https://github.com/ChevvyOkK/menyoo-map-converter): превращает карты Menyoo в ресурс FiveM.

## Лицензия

MIT
