# Объявления ВКонтакте

Мини-приложение для поиска и публикации объявлений. Основная платформа — **ВКонтакте**: VK Bridge на клиенте, проверка подписи параметров запуска на сервере, публикация в сообщество через VK API. **MAX** — необязательный исходящий канал кросспостинга; MAX Mini App и поток MAX → VK не поддерживаются.

## Возможности

- Поиск объявлений с фильтрами по категории, подкатегории, цене и тексту.
- Создание объявления с фотографиями, категорией, ценой, телефоном и явным согласием на публикацию телефона.
- Публикация в сообщество ВКонтакте через `wall.post` с идемпотентным `guid`.
- Профиль продавца, отметка «продано», скрытие и полное удаление объявлений.
- Жалобы на объявления и очередь ручной модерации.
- Локальная модерация: правила-слова, регулярные выражения, категории, эвристики, приоритетная очередь.
- Админка: сводка, модерация, жалобы, категории, правила, роли, журнал действий.
- PostgreSQL-очередь публикации/скрытия/удаления с повторными попытками и cron-очисткой.
- Опциональный кросспост VK → MAX: HTML-разметка, экранирование, кнопки `link`, лимит 4000 символов.

## Архитектура

```
frontend/  React + Vite + @vkontakte/vk-bridge (VK Mini App)
backend/   Fastify + PostgreSQL
  src/auth.js          проверка подписи параметров запуска VK
  src/vk.js            VK API: users.get, groups.isMember, wall.post, wall.delete, photos.*
  src/max.js           опциональный MAX-клиент (HTML, 4000 символов, link-кнопки)
  src/publish-queue.js PostgreSQL publish_queue: publish/hide/delete, reconciliation
  src/maintenance.js   очистка orphan-медиа и retention служебных таблиц
  src/media-url.js     HMAC-подпись URL непубличных фото
  src/worker.js        воркер очереди, очистки медиа и retention
  migrations/          нумерованные SQL-миграции (001–012)
```

`publish_queue` — источник истины для жизненного цикла публикаций. BullMQ/Redis не требуется.

Legacy-таблицы MAX-эпохи (`sync_rules`, `vk_groups`, `processed_webhook_events`, `synced_messages`) в этом цикле не удаляются и считаются deprecated; см. раздел «Технический долг».

## Требования

- Node.js 22+
- PostgreSQL 16+
- VK Mini App с включённым доступом к API и сообщество ВКонтакте

## Быстрый старт (локально)

```bash
npm ci
cp .env.example .env
# отредактируйте DATABASE_URL и VK_* переменные
npm run db:migrate
npm run dev
```

- API: http://localhost:3000
- Frontend dev: http://localhost:5173
- `ALLOW_DEV_AUTH=true` позволяет работать без параметров запуска VK (только вне production).

## Настройка ВКонтакте

1. Создайте Mini App в VK и укажите его URL (HTTPS-хостинг собранного фронтенда).
2. Заполните окружение:
   - `VK_APP_ID` — ID приложения;
   - `VK_APP_SECRET` — защищённый ключ приложения (для проверки `sign`);
   - `VK_GROUP_ID` — ID сообщества без минуса (куда публикуются объявления);
   - `VK_ACCESS_TOKEN` — токен сообщества (scope: `wall`, `photos`, `groups`) для `wall.post`, `wall.delete`, `photos.getWallUploadServer`, `photos.saveWallPhoto`, `groups.isMember`;
   - `VK_MINI_APP_URL` — публичный URL мини-приложения (используется в кнопках MAX-кросспоста; кнопка продавца ведёт на `<VK_MINI_APP_URL>#user=<vk_user_id>`);
   - `MEDIA_URL_SECRET` — отдельный секрет HMAC для подписанных URL непубличных фото (если пусто, выводится из `VK_APP_SECRET`);
   - `VK_LAUNCH_MAX_AGE_SECONDS` — максимальный возраст launch params, по умолчанию `21600` (6 часов).
3. При необходимости включите `VK_REQUIRE_GROUP_MEMBERSHIP=true` — тогда создавать объявления смогут только участники сообщества (проверка `groups.isMember`).

Параметры запуска VK (`vk_user_id`, `vk_app_id`, `vk_ts`, `sign`) приходят в query string. Фронтенд замораживает исходные launch params при старте и передаёт их в заголовке `X-VK-Launch-Params`; внутренняя навигация использует только hash (`#listing=`, `#user=`), поэтому query string не меняется. Сервер проверяет HMAC-SHA256 подпись, срок жизни (`VK_LAUNCH_MAX_AGE_SECONDS`) и `vk_app_id`. Идентификатор пользователя из клиента не принимается на веру, MAX initData для VK не используется.

### CSP и iframe

Штатный `@fastify/helmet` настроен с `X-Frame-Options: false` и CSP `frame-ancestors 'self' https://vk.com https://*.vk.com https://*.vk.me https://*.vk-apps.com`, чтобы мини-приложение открывалось в iframe desktop-версии VK. `script-src 'self'`, `style-src 'self' 'unsafe-inline'`, `img-src 'self' data: blob: https://*.userapi.com https://vk.com`, `connect-src 'self'`, `object-src 'none'`, `base-uri 'self'`. Статика раздаётся Fastify (`@fastify/static` 11); fallback — раздача `frontend/dist` через nginx и удаление плагина.

## API

| Метод | Маршрут | Описание |
|---|---|---|
| GET | `/api/health`, `/api/ready` | Проверка живости и зависимостей |
| GET | `/api/public-config` | Версия согласия, VK app id, статус MAX-кросспоста |
| GET | `/api/me` | Текущий пользователь VK и роль |
| GET | `/api/categories` | Категории и подкатегории |
| GET | `/api/listings` | Поиск и пагинация |
| GET | `/api/listings/:id` | Карточка объявления |
| GET | `/api/sellers/:userId` | Профиль продавца |
| POST | `/api/upload` | Загрузка изображения |
| POST | `/api/listings` | Создание объявления |
| PATCH | `/api/listings/:id/sold` | Отметка «продано» |
| GET | `/api/listings/:id/status` | Статус публикации |
| POST | `/api/listings/:id/hide` | Скрыть объявление |
| DELETE | `/api/listings/:id` | Полное удаление |
| POST | `/api/complaints` | Жалоба на объявление |
| GET | `/api/moderation/queue` | Очередь модерации |
| POST | `/api/moderation/:id/approve` | Одобрить |
| POST | `/api/moderation/:id/reject` | Отклонить |
| POST | `/api/moderation/:id/hide` | Скрыть |
| GET | `/api/admin/*` | Сводка, жалобы, категории, правила, роли, журнал |

Ограничения скорости: pre-auth IP-лимитер на `REQUESTS_PER_MINUTE` (исключения `/api/health`, `/api/ready`) и маршрутные лимиты через `@fastify/rate-limit` с `hook: 'preHandler'`; ключ маршрутного лимита — подтверждённые `platform` и `userId`.

## Жизненный цикл объявления

- **Публикация**: задачи `publish` создаются атомарно в транзакции создания одобренного объявления (для VK и, если включён MAX, для MAX). После одобрения модератором задачи ставятся в той же транзакции, что и смена статуса.
- **Видимость модерации**: публично видны только объявления `status='published' AND moderation_status='approved'`. При достижении порога жалоб (`COMPLAINT_REVIEW_THRESHOLD`) объявление переводится в `moderation_status='pending'` и сразу исчезает из поиска до одобрения модератором.
- **Скрытие**: `status='hidden'`, запись сохраняется; посты удаляются задачами `hide` с `on_complete='preserve'` (в транзакции с `SELECT ... FOR UPDATE`). Восстановление скрытых объявлений не поддерживается.
- **Удаление**: `status='deleting'`, задачи `delete` с `on_complete='remove'`. Запись удаляется только если все delete-задачи выполнены, `vk_post_id IS NULL` и MAX-пост отсутствует или MAX отключён.
- **Ошибка удаления/скрытия**: для `status IN ('hidden','blocked')` выставляется `sync_status='hidden'`, для `deleting` — `deleting`; cron повторяет `failed` задачи delete/hide старше 1 часа (включая `blocked`) и удаляет запись только после успеха.
- **Reconciliation**: cron создаёт пропавшие задачи — `publish` для `pending+approved` без `vk_post_id` и без задачи старше 2 минут, `hide` для `hidden` с постами, `delete` для `deleting` с постами. Запись в `deleting` с живыми постами и без delete-задач не удаляется, а получает delete-задачи.
- **`wall.delete`**: ошибки VK 15/100 не считаются успехом автоматически; выполняется проверка `wall.getById`, и только пустой ответ означает, что пост удалён. Иначе исходная ошибка повторяется.
- **MAX отключён**: для удаления достаточно успешной задачи VK.

## Медиа и retention

- Непубличные фото (владелец, модерация) отдаются по подписанным URL: HMAC-SHA256 по `assetId + exp`, срок жизни `MEDIA_URL_TTL_SECONDS` (1 ч), `Cache-Control: private, no-store`. Публичные фото одобренных объявлений доступны без подписи с `public, max-age=31536000, immutable`.
- Маршрут `/api/media/:assetId` не выполняет аутентификацию и upsert пользователя на каждый `<img>`: достаточно публичной видимости или валидной подписи.
- Воркер периодически (интервал `MEDIA_CLEANUP_INTERVAL_MS`, по умолчанию 1 ч) удаляет orphan-медиа без `listing_media` старше `MEDIA_ORPHAN_TTL_HOURS` (24 ч) — сначала файл, затем строку — и подметает нессылочные файлы в `MEDIA_DIRECTORY` старше TTL, не трогая `.tmp`.
- Retention (воркер, интервал `RETENTION_INTERVAL_MS`): `sync_logs` — 90 дней, `processed_webhook_events` — 30 дней, `usage_daily` — 180 дней, `admin_actions` — 365 дней; done-задачи очереди — 7 дней. Сроки настраиваются переменными `RETENTION_*_DAYS`.
- Дашборд/мониторинг: воркер дожидается текущей работы перед `pool.end()` при graceful shutdown.

## MAX-кросспост (опционально)

Включается только при заданных `MAX_BOT_TOKEN` и `MAX_PUBLISH_CHAT_ID`.

- Формат `html`, `<b>жирный</b>`, экранирование пользовательских полей.
- Итоговый текст не превышает 4000 символов **после** экранирования и разметки; описание усекается до сборки.
- Кнопки — `link`: профиль продавца в мини-приложении (`VK_MINI_APP_URL#user=<id>`) и открытие приложения, а не `open_app`.
- `Retry-After` парсится безопасно, ответы с `success: false` считаются ошибкой.

## Тесты и проверки

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm audit --omit=dev --audit-level=high
```

- `backend/test/auth.test.js` — подпись VK, срок жизни, app id, base64url.
- `backend/test/app.test.js` — helmet/CSP `frame-ancestors`, JSON 404 для `/api`, pre-auth IP-лимит.
- `backend/test/max.test.js` — экранирование, лимит 4000, `link`-кнопки, `miniAppProfileUrl`, `success:false`, `Retry-After`.
- `backend/test/vk.test.js` — VK API-клиент и корректный `wall.delete` (15/100 + `wall.getById`).
- `backend/test/media-url.test.js` — HMAC-подпись, срок жизни, подделка, fallback на `VK_APP_SECRET`.
- `backend/test/publish-queue.test.js` — координация done/failed и платформы.
- `backend/test/integration.test.js`, `lifecycle.test.js`, `media-access.test.js`, `maintenance.test.js`, `ratelimit.test.js` — PostgreSQL-интеграция (запускаются при `TEST_DATABASE_URL`): публикация, жалобы и видимость, hide/delete failure + cron retry, reconciliation, подписанные медиа, retention/orphan media, лимит 429 по `platform:userId`.
- `frontend/src/vk.test.ts`, `navigation.test.tsx`, `pages/CreatePage.test.tsx` — заморозка launch params, hash-навигация, VK-тема, ротация `clientRequestId`.

Интеграционные тесты:

```bash
TEST_DATABASE_URL=postgres://ads_user:test@127.0.0.1:5432/obyavleniya_test npm test
```

CI (`.github/workflows/ci.yml`): lint, typecheck, миграции, backend+frontend тесты, `npm audit --omit=dev --audit-level=high`, отдельный job `docker build`.

## Docker

```bash
cp .env.example .env
docker compose up -d --build
```

Сервис `migrate` больше не под profile: `api` и `worker` зависят от его успешного завершения (`service_completed_successfully`). API и собранный фронтенд раздаются на `127.0.0.1:3001`. Для production поставьте HTTPS-прокси (nginx/Caddy) и укажите его URL в настройках VK Mini App.

## Staging checklist

1. Вход через VK Mini App (desktop iframe и мобильный клиент), проверка заморозки launch params после навигации.
2. Создание объявления с фото и категорией; публикация в сообщество VK; при включённом MAX — кросспост и кнопка продавца `#user=`.
3. Жалобы до порога → объявление исчезает из поиска → approve → снова видно.
4. Hide и delete: пост удаляется, запись удаляется только после успешной delete-задачи; сбой VK API → `failed` → cron-повтор.
5. Непубличные фото: без подписи 404, подписанный URL 200, истёкший/подделанный 404.
6. Тёмная тема VK (`VKWebAppUpdateConfig`) и safe-area на мобильном.
7. `migrate → api/worker`, `npm audit --omit=dev --audit-level=high` — 0 high, Docker build зелёный.

## Технический долг

- Legacy-таблицы MAX-эпохи (`sync_rules`, `vk_groups`, `processed_webhook_events`, `synced_messages`) не удаляются в этом цикле; `processed_webhook_events` очищается retention-джобой. Удаление — отдельным решением владельца.
- `admin_users.max_user_id` хранит VK user id несмотря на историческое имя; переименование в `vk_user_id` отложено как косметическое и рискованное для миграции.
- `LICENSE` не выбран — решение владельца.

## Миграции

Миграции нумерованные и идемпотентные, применяются с advisory lock:

```bash
npm run db:migrate
npm run db:migrate:dry
```

Не сбрасывайте существующую схему деструктивно: добавляйте новые файлы `013_*.sql` и далее. `009_cleanup_legacy_columns.sql` можно отложить через `MIGRATE_SKIP_CLEANUP=true`. Миграция `012_backfill_sync_status.sql` только заполняет `sync_status` по `status` для старых строк (без destructive-операций).

## Безопасность

- Секреты и токены — только в окружении; `.env` не коммитится. В production задайте `VK_APP_SECRET`, `VK_ACCESS_TOKEN`, `ADMIN_TOKEN`, `MEDIA_URL_SECRET`, `POSTGRES_PASSWORD`; MAX-переменные опциональны.
- Подпись параметров запуска VK проверяется на сервере; клиентский `vk_user_id` не является доказательством личности.
- Внешние API в тестах замоканы.
- Публикация телефона возможна только при явном согласии (`phone_consent_at`).
- Доступ к медиа: публично — только `published + approved`; владелец и модерация получают подписанные HMAC-URL с TTL 1 ч.

Дополнительно: [SECURITY.md](SECURITY.md).