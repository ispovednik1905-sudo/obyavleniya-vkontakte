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
  src/publish-queue.js PostgreSQL publish_queue: publish/hide/delete
  src/worker.js        воркер очереди и cron-очистки
  migrations/          нумерованные SQL-миграции (001–011)
```

`publish_queue` — источник истины для жизненного цикла публикаций. BullMQ/Redis не требуется.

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
   - `VK_ACCESS_TOKEN` — токен сообщества с правами на `wall`, `photos` и `groups`;
   - `VK_MINI_APP_URL` — публичный URL мини-приложения (используется в кнопках MAX-кросспоста).
3. При необходимости включите `VK_REQUIRE_GROUP_MEMBERSHIP=true` — тогда создавать объявления смогут только участники сообщества (проверка `groups.isMember`).

Параметры запуска VK (`vk_user_id`, `vk_app_id`, `vk_ts`, `sign`) приходят в query string. Фронтенд передаёт их в заголовке `X-VK-Launch-Params`; сервер проверяет HMAC-SHA256 подпись, срок жизни (`VK_LAUNCH_MAX_AGE_SECONDS`) и `vk_app_id`. Идентификатор пользователя из клиента не принимается на веру, MAX initData для VK не используется.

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

Ограничения скорости задаются на уровне маршрута через `@fastify/rate-limit` с `hook: 'preHandler'`; ключ — подтверждённые `platform` и `userId`.

## Жизненный цикл объявления

- **Публикация**: задачи `publish` создаются для VK и, если включён MAX, для MAX.
- **Скрытие**: `status='hidden'`, запись сохраняется; посты удаляются задачами `hide` с `on_complete='preserve'`. Восстановление скрытых объявлений не поддерживается.
- **Удаление**: `status='deleting'`, задачи `delete` с `on_complete='remove'`. Запись удаляется только после успешного удаления со всех включённых площадок.
- **Ошибка удаления**: запись остаётся в `sync_status='deleting'`; cron-джоба логирует `vk_delete_failed` / `max_delete_failed`, повторяет задачи и удаляет запись после успеха.
- **MAX отключён**: для удаления достаточно успешной задачи VK.

## MAX-кросспост (опционально)

Включается только при заданных `MAX_BOT_TOKEN` и `MAX_PUBLISH_CHAT_ID`.

- Формат `html`, `<b>жирный</b>`, экранирование пользовательских полей.
- Итоговый текст не превышает 4000 символов **после** экранирования и разметки; описание усекается до сборки.
- Кнопки — `link` (профиль ВКонтакте и мини-приложение), а не `open_app`.
- `Retry-After` парсится безопасно, ответы с `success: false` считаются ошибкой.

## Тесты и проверки

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

- `backend/test/auth.test.js` — подпись VK, срок жизни, app id, base64url.
- `backend/test/max.test.js` — экранирование, лимит 4000, `link`-кнопки, `success:false`, `Retry-After`.
- `backend/test/vk.test.js` — VK API-клиент.
- `backend/test/publish-queue.test.js` — координация done/failed и платформы.
- `backend/test/integration.test.js` — полный цикл с PostgreSQL (запускается при `TEST_DATABASE_URL`).

Интеграционные тесты:

```bash
TEST_DATABASE_URL=postgres://ads_user:test@127.0.0.1:5432/obyavleniya_test npm test
```

## Docker

```bash
cp .env.example .env
docker compose --profile tools run --rm migrate
docker compose up -d --build api worker
```

API и собранный фронтенд раздаются на `127.0.0.1:3001`. Для production поставьте HTTPS-прокси (nginx/Caddy) и укажите его URL в настройках VK Mini App.

## Миграции

Миграции нумерованные и идемпотентные, применяются с advisory lock:

```bash
npm run db:migrate
npm run db:migrate:dry
```

Не сбрасывайте существующую схему деструктивно: добавляйте новые файлы `012_*.sql` и далее. `009_cleanup_legacy_columns.sql` можно отложить через `MIGRATE_SKIP_CLEANUP=true`.

## Безопасность

- Секреты и токены — только в окружении; `.env` не коммитится.
- Подпись параметров запуска VK проверяется на сервере; клиентский `vk_user_id` не является доказательством личности.
- Внешние API в тестах замоканы.
- Публикация телефона возможна только при явном согласии (`phone_consent_at`).
- Доступ к медиа ограничен владельцем или публично видимым объявлением.

Дополнительно: [SECURITY.md](SECURITY.md).