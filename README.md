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
  src/vk-usage.js      учёт месячного расхода вызовов VK API и warning-порогов
  src/max.js           опциональный MAX-клиент (HTML, 4000 символов, link-кнопки)
  src/publish-queue.js PostgreSQL publish_queue: publish/hide/delete, reconciliation
  src/maintenance.js   очистка orphan-медиа и retention служебных таблиц
  src/media-url.js     HMAC-подпись URL непубличных фото
  src/worker.js        воркер очереди, очистки медиа и retention
  src/settings.js      runtime-настройки админки (MAX-кросспост, автомодерация)
  src/vk-id.js         VK ID OAuth (PKCE, refresh) для пользовательского токена VK API
  migrations/          нумерованные SQL-миграции (001–016)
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

## Настройка и подключение приложения в VK

### 1. Создание Mini App

1. Откройте `dev.vk.ru` (или список приложений ВКонтакте) → «Создать приложение».
2. Укажите тип **Мини-приложение**, название (3–34 символа: буквы, цифры, дефисы, пробелы, двоеточия и тире), категорию и подтвердите действие в мобильном ВК. Категория после публикации меняется только через поддержку.
3. Получите `VK_APP_ID`. В настройках приложения «Разработка → Ключи доступа» возьмите «Защищённый ключ» — это `VK_APP_SECRET` для проверки подписи launch params.

### 2. Размещение и доступ

1. Настройки → **Размещение**: задайте HTTPS URL приложения отдельно для десктопной версии сайта (iframe), мобильной версии сайта (`m.vk.ru`, WebView) и мобильного приложения (WebView).
2. Сразу после создания «Состояние для пользователей» = **Отключено**: приложение запускают только создатель и администраторы. Для закрытого пилота используйте «Тестовые группы» (до 25 групп, до 1000 участников, до 100 добавлений за раз) и «Режим разработки». Приоритет URL: URL тестовой группы → URL режима разработки → основной URL.
3. Для всех пользователей переключите «Состояние для пользователей» → **Включено** (в каталоге/Одноклассниках — отдельная модерация).
4. VK Tunnel с 02.10.2025 недоступен: для запуска внутри VK нужен публичный HTTPS staging-URL, а не localhost.
5. При размещении на VK Mini Apps Hosting URL меняется после каждого деплоя, а `localStorage`/cookies теряются — используйте `VKWebAppStorageSet/Get` или собственный сервер (как в этом проекте).

### 3. Переменные окружения

- `VK_APP_ID` — ID приложения;
- `VK_APP_SECRET` — защищённый ключ приложения (проверка `sign`);
- `VK_ACCESS_TOKEN` — ключ доступа VK API для `wall.*`, `photos.*`, `users.get`, `groups.isMember`;
- `VK_WALL_PUBLISH_ENABLED` — по умолчанию `true`; при `false` задачи `wall.post` в ВК не создаются, объявление публикуется только в MAX (`VK → MAX` с фото), а в приложении остаётся `published`;
- `VK_GET_BY_ID_TOKEN` — необязательный отдельный ключ (service/user) для `wall.getById` при проверке `wall.delete`; если пусто, используется `VK_ACCESS_TOKEN`;
- `VK_ID_CLIENT_ID`, `VK_ID_REDIRECT_URI`, `VK_ID_SCOPES`, `VK_ID_SERVICE_TOKEN`, `VK_ID_REVOKE_URL` — VK ID Web-приложение (аналог Standalone) для получения пользовательского токена с расширенными правами `wall`/`photos`; поток OAuth 2.1 Authorization Code + PKCE (`S256`) с обменом кода на бэкенде; токен и refresh token хранятся зашифрованными в `vk_user_tokens` (`SECRETS_KEY`), обновляются автоматически; подключается в админке кнопкой «Подключить VK ID» (см. «VK ID OAuth»);
- `SECRETS_KEY` — ключ шифрования `vk_user_tokens` и `app_settings` (AES-256-GCM); в production обязателен (≥ 32 символов); ранее сохранённые значения без него расшифровываются через legacy-ключ `MEDIA_URL_SECRET`/`VK_APP_SECRET`;
- `VK_GROUP_ID` — ID сообщества без минуса (куда публикуются объявления);
- `VK_GROUP_NAME`, `VK_GROUP_URL` — название и ссылка сообщества для экрана обязательной подписки (по умолчанию `bazar_krasnoyarsk` и `https://vk.com/club<VK_GROUP_ID>`);
- `VK_API_URL` — по умолчанию `https://api.vk.ru/method`, `VK_API_VERSION=5.199` (последняя версия в списке версий VK; в `api/api-requests` упомянута 5.131 — параметр настраиваемый);
- `VK_API_MONTHLY_LIMIT` — лимит вызовов VK API в месяц для мониторинга (по умолчанию `10000` — лимит без верификации бизнес-профиля VK ID; после верификации — `100000000`);
- `VK_MINI_APP_URL` — публичный URL мини-приложения (если пусто — `https://vk.ru/app<VK_APP_ID>`); кнопка продавца в MAX ведёт на `<VK_MINI_APP_URL>#user=<vk_user_id>`;
- `MEDIA_URL_SECRET` — отдельный секрет HMAC для подписанных URL непубличных фото (если пусто, выводится из `VK_APP_SECRET`);
- `VK_LAUNCH_MAX_AGE_SECONDS` — максимальный возраст launch params, по умолчанию `21600` (6 часов);
- `VK_REQUIRE_GROUP_MEMBERSHIP` — по умолчанию `false`. При `true` приложение при открытии проверяет подписку на `VK_GROUP_ID` (`groups.isMember`), показывает экран «Подпишитесь на сообщество» с кнопкой «Подписаться» (`VKWebAppJoinGroup` + ссылка на сообщество) и «Я подписался» (`POST /api/me/membership`, принудительная проверка без кеша); до подписки backend возвращает `403 auth.group_membership` на создание объявления, загрузку, жалобы и действия со своими объявлениями. Администраторы/модераторы проходят без подписки. Внимание: VK может считать ограничение функций подпиской нарушением правил для публичного каталога/плагина — включайте осознанно и по согласованию с VK.

### 4. Подключение к сообществу

1. В настройках приложения «Информация → Официальное сообщество» выберите сообщество (где создатель приложения — администратор): приложение появится в разделе «Приложения» сообщества.
2. Включите «Запуск приложения из сообщества», чтобы Mini App можно было добавить в сообщество и запускать оттуда. В сообщество можно добавить одно мини-приложение и до пяти плагинов; плагин — отдельный тип приложения, работающий только в контексте сообщества.
3. Ключ сообщества создаётся в сообществе: «Управление → Дополнительно → Работа с API → Ключи доступа → Создать ключ». Укажите ID сообщества в `VK_GROUP_ID`.
4. При запуске из сообщества VK передаёт launch params `vk_group_id` и `vk_viewer_group_role`; приложение сейчас всегда использует `VK_GROUP_ID` из окружения (single-community).
5. Если в реальном сообществе ключ сообщества не проходит `wall.post`/`photos.*`/`wall.getById` (см. «Ограничения VK API»), зафиксируйте решение по токену/верификации до пилота.

### 4.1. VK ID OAuth для публикации (Standalone/Web)

По ответу поддержки VK `wall.post`, `wall.delete`, `photos.getWallUploadServer` и `photos.saveWallPhoto` требуют **пользовательский токен**; Mini Apps для постинга не предназначены. Mini App `54980185` остаётся интерфейсом, а для публикации создаётся отдельное приложение:

1. В `https://id.vk.ru/business/go` подтвердите бизнес-профиль и создайте Web-приложение: базовый домен `kilocloud.online`, доверенный redirect URL `https://kilocloud.online/api/auth/vk/callback`. По документации VK ID обмен кода на бэкенде — это поток для **конфиденциального** приложения: в «Ключи доступа» выберите `Уровень конфиденциальности: Конфиденциальное`, укажите `IP-адрес сервера` (внешний IP бэкенда, например `132.243.230.77`) и возьмите оттуда `Сервисный ключ доступа` → `VK_ID_SERVICE_TOKEN`. Публичное приложение тоже работает с нашим бэкендом, но это отклонение от документации VK ID (по докам для публичного обмен кода выполняется на фронтенде) и лимит 15 000 запросов/сутки на IP вместо 120 000 на приложение.
2. В «Доступы → Расширенные доступы» должны быть доступны `wall`, `photos` (и `groups` при необходимости). Базовые доступы VK ID — только `vkid.personal_info`, `email`, `phone`; расширенные (`wall`, `friends`, `photos.get` и др.) выдаются в исключительных случаях по запросу на `devsupport@corp.vk.com` после подтверждения бизнес-профиля. Если прав нет — VK ID выдаст только `vkid.personal_info`.
3. Заполните `VK_ID_CLIENT_ID`, `VK_ID_REDIRECT_URI`, `VK_ID_SCOPES`, `SECRETS_KEY`, для конфиденциального приложения — `VK_ID_SERVICE_TOKEN`, в `.env` и перезапустите `api`/`worker`. В production `VK_ID_REDIRECT_URI` обязателен и должен использовать `https`, точно совпадая с redirect URL в кабинете VK ID.
4. Войдите в Mini App как администратор (VK ID из `admin_users`), откройте **Админка → Сводка → Настройки → «Публикация во ВКонтакте (VK ID OAuth)»** и нажмите **«Подключить VK ID»**. Авторизация откроется в новой вкладке браузера; войдите под аккаунтом администратора сообщества. Вне VK приложение рендерится сразу (VK Bridge не блокирует запуск), а `?vk_id=connected|denied|error` открывает вкладку «Админка» с уведомлением.
5. После возврата на `/?vk_id=connected` токены сохранены; админка показывает выданные права и предупреждает, если не выданы `wall`/`photos`. Access token живёт 1 час, refresh token — 180 дней; `worker` обновляет access token под блокировкой строки (одновременный refresh не дублируется) и передаёт в refresh только фактически выданный `scope`. Сетевые ошибки/5xx/таймаут (10 с) — временные: подключение остаётся `active`, задача очереди повторяется. Только постоянные OAuth-ошибки (`invalid_grant`, `invalid_client`, `unauthorized_client`, `access_denied`, `invalid_scope` и т.п.; HTTP 4xx кроме 408/429) переводят подключение в `reconnect_required`, пишут `vk_id.refresh_failed` в журнал и требуют «Переподключить VK ID». Ответы обмена кода и refresh без `state` или с другим `state` отклоняются как скомпрометированные. Refresh token одноразовый: повторное использование старого токена VK ID инвалидирует всю сессию, поэтому при обрыве ответа после ротации потребуется переподключение.
6. Если VK ID настроен (`VK_ID_CLIENT_ID`), публикация и удаление **не подменяются** community-токеном: при неподключённом VK ID, `reconnect_required` или отсутствии `wall`/`photos` в выданном `scope` задача завершается понятной постоянной ошибкой. Fallback на `VK_ACCESS_TOKEN` используется только когда VK ID не сконфигурирован.
7. `state` одноразовый (атомарный `DELETE ... RETURNING`, TTL 10 мин, 64 hex-символа ≥ 32 по требованиям VK ID) и хранит инициатора (`initiated_by`); callback принимает как обычные query-параметры (`code`, `state`, `device_id`), так и `payload` (JSON, как описано в «Авторизация без SDK для Web»), различает `connected`/`denied`/`error` и пишет аудит `vk_id.connected`/`vk_id.authorization_denied`/`vk_id.callback_failed`. «Отключить VK ID» вызывает `POST VK_ID_REVOKE_URL` (`https://id.vk.ru/oauth2/revoke`, `client_id` + `access_token`) и удаляет токены локально; `/oauth2/logout` не вызывается, чтобы не завершать сессию пользователя в VK ID.
8. PKCE (`code_verifier`/`code_challenge`) и `state` генерируются на бэкенде и не покидают его — это осознанное отклонение от буквы VK ID (дока предлагает генерировать PKCE на фронтенде и передавать `code_verifier` на бэкенд при обмене); для нас это безопаснее, т.к. `verifier` не попадает в браузер. `id_token` VK ID не используется: личность подтверждаем по `user_id` из ответа token endpoint по TLS; токены хранятся зашифрованными.

### 5. Параметры запуска, подпись и hash

Параметры запуска VK (`vk_user_id`, `vk_app_id`, `vk_ts`, `sign`, при прямой ссылке — `hash`) приходят в query string. Фронтенд замораживает исходные launch params при старте и передаёт их в заголовке `X-VK-Launch-Params`; внутренняя навигация использует только hash (`#listing=`, `#user=`), поэтому query string не меняется.

- Сервер проверяет HMAC-SHA256 подпись по параметрам **с префиксом `vk_`** (сортировка по ключу, `encodeURIComponent` для ключей и значений), срок жизни (`VK_LAUNCH_MAX_AGE_SECONDS`) и `vk_app_id`. Прочие query-параметры (например, `hash`) в подпись не входят.
- При запуске по прямой ссылке `https://vk.ru/app{ID}#user=42` VK передаёт содержимое после `#` в launch-параметре `hash`. Фронтенд восстанавливает из него `window.location.hash` (сначала из URL, затем через `VKWebAppGetLaunchParams`) и слушает `VKWebAppChangeFragment`/`VKWebAppLocationChanged`.
- Идентификатор пользователя из клиента не принимается на веру, MAX initData для VK не используется.
- `VKWebAppInit` вызывается до первого рендера; тема — через `VKWebAppGetConfig`/`VKWebAppUpdateConfig`.

### CSP и iframe

Штатный `@fastify/helmet` настроен с `X-Frame-Options: false` и CSP `frame-ancestors 'self' https://vk.com https://*.vk.com https://vk.ru https://*.vk.ru https://*.vk.me https://*.vk-apps.com` (VK работает на доменах `vk.com` и `vk.ru`, включая `m.vk.ru`), чтобы мини-приложение открывалось в iframe desktop-версии VK. `script-src 'self'`, `style-src 'self' 'unsafe-inline'`, `img-src 'self' data: blob: https://*.userapi.com https://*.vkuserphoto.ru https://*.vk.com https://vk.com https://vk.ru`, `connect-src 'self'`, `object-src 'none'`, `base-uri 'self'`. Статика раздаётся Fastify (`@fastify/static` 11); fallback — раздача `frontend/dist` через nginx и удаление плагина.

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

- **Публикация**: задачи `publish` создаются атомарно в транзакции создания одобренного объявления (для VK и, если включён MAX, для MAX). После одобрения модератором задачи ставятся в той же транзакции, что и смена статуса. Платформы независимы: если MAX-пост опубликован (с фото/кнопками), объявление остаётся `published` даже при ошибке ВК (например, `VK ID granted scope is missing required permissions`); текст ошибки ВК сохраняется в `publish_error`, задача ВК — `failed` для ручной перепубликации после выдачи прав.
- **Квоты загрузки**: `UPLOADS_PER_MINUTE=20` по умолчанию, чтобы пользователь мог загрузить все фото одного объявления (до 10) без `429`; дневной лимит `UPLOADS_PER_DAY=100`.
- **Видимость модерации**: публично видны только объявления `status='published' AND moderation_status='approved'`. По умолчанию включена **автоматическая модерация** (`AUTO_MODERATION_ENABLED=true` / переключатель в админке): `reject`-правила сразу отклоняют объявление, остальные публикуются без ручного одобрения (включая эвристики `review` и строгие категории). Если автомодерация выключена в админке, решения `review` и строгие категории попадают в ручную очередь. При достижении порога жалоб (`COMPLAINT_REVIEW_THRESHOLD`) объявление переводится в `moderation_status='pending'` и сразу исчезает из поиска до одобрения модератором; о новой жалобе администраторы получают сообщение в личные сообщения ВКонтакте (через `messages.send` от сообщества).
- **Админка**: вкладка «Сводка» показывает статусы, очередь, расход VK API и переключатели **MAX-кросспоста** (`app_settings.max_crosspost_enabled`; включается только если в `.env` заданы `MAX_BOT_TOKEN` и `MAX_PUBLISH_CHAT_ID`) и **автоматической модерации**. Вверху админки есть встроенная инструкция по всем вкладкам.
- **Скрытие**: `status='hidden'`, запись сохраняется; посты удаляются задачами `hide` с `on_complete='preserve'` (в транзакции с `SELECT ... FOR UPDATE`). Восстановление скрытых объявлений не поддерживается.
- **Удаление**: `status='deleting'`, задачи `delete` с `on_complete='remove'`. Запись удаляется только если все delete-задачи выполнены, `vk_post_id IS NULL` и MAX-пост отсутствует или MAX отключён.
- **Ошибка удаления/скрытия**: для `status IN ('hidden','blocked')` выставляется `sync_status='hidden'`, для `deleting` — `deleting`. Транзиентные ошибки (`1`, `6`, `9`, `10`, сеть/5xx/429) повторяются с backoff; постоянные (`5`, `7`, `14`, `15`, `20`, `21`, `23`, `27`, `28`, `100`, `104`, `113`, `203`, `210`, `703`) сразу переводятся в терминальный `failed`, пишутся в `sync_logs` и `admin_actions` (`queue.permanent_failure`). Cron повторяет только `failed` delete/hide старше 1 часа без пометки `permanent:` (включая `blocked`).
- **Reconciliation**: cron создаёт пропавшие задачи — `publish` для `pending+approved` без `vk_post_id` и без задачи старше 2 минут, `hide` для `hidden` с постами, `delete` для `deleting` с постами. Запись в `deleting` с живыми постами и без delete-задач не удаляется, а получает delete-задачи.
- **`wall.delete`**: ошибки VK `15`/`100`/`104` не считаются успехом автоматически; выполняется проверка `wall.getById` (с `VK_GET_BY_ID_TOKEN`, если задан, иначе `VK_ACCESS_TOKEN`), и только пустой ответ означает, что пост удалён. Иначе исходная ошибка обрабатывается по классификации выше.
- **`guid` и 1 час**: `guid` у `wall.post` действует 1 час. Автоматические повторы, которые выходят за часовое окно от создания задачи, завершаются постоянной ошибкой `guid window` (ручная перепубликация), чтобы не создавать дубли постов.
- **Лимит VK API**: профиль пользователя (`users.get`) кешируется в таблице `users` и запрашивается у VK только при отсутствии сохранённых полей; членство в сообществе кешируется на 30 минут; `photos.getWallUploadServer` вызывается один раз на объявление, затем `photos.saveWallPhoto` на каждое фото. Вызовы методов учитываются в `vk_api_usage_daily`, отображаются в `/api/admin/stats` (`vkApiCallsMonth`/`vkApiMonthlyLimit`), воркер пишет warning при 80% и 100% лимита `VK_API_MONTHLY_LIMIT`.
- **Ограничения VK API**: VK API вызывается через `api.vk.ru` с `Authorization: Bearer <token>`. Актуальная документация VK противоречива по правам: `wall.post` помечен «не используется в играх и мини-приложениях», для `wall.post`/`wall.delete`/`photos.*` указан только пользовательский ключ Standalone Implicit Flow, а в правах ключа сообщества нет `wall`/`groups`; `wall.getById` поддерживает пользовательский/сервисный ключ. До пилота проверьте реальный токен на тестовом сообществе и при необходимости используйте `VK_GET_BY_ID_TOKEN`/верификацию VK ID business или решение поддержки VK.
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

- `backend/test/auth.test.js` — подпись VK (только `vk_`-параметры, URL-кодирование значений), срок жизни, app id, base64url.
- `backend/test/app.test.js` — helmet/CSP `frame-ancestors` (`vk.com`, `vk.ru`, `m.vk.ru`), JSON 404 для `/api`, pre-auth IP-лимит.
- `backend/test/max.test.js` — экранирование, лимит 4000, `link`-кнопки, `miniAppProfileUrl`, `success:false`, `Retry-After`.
- `backend/test/vk.test.js` — VK API-клиент (`api.vk.ru`, `Authorization: Bearer`), загрузка фото одним upload server, корректный `wall.delete` (15/100/104 + `wall.getById`), классификация ошибок.
- `backend/test/media-url.test.js` — HMAC-подпись, срок жизни, подделка, fallback на `VK_APP_SECRET`.
- `backend/test/publish-queue.test.js` — координация done/failed и платформы.
- `backend/test/integration.test.js`, `lifecycle.test.js`, `media-access.test.js`, `maintenance.test.js`, `ratelimit.test.js`, `profile-cache.test.js` — PostgreSQL-интеграция (запускаются при `TEST_DATABASE_URL`): публикация, жалобы и видимость + уведомление админа в VK, hide/delete failure + cron retry, постоянные ошибки без повторного retry, guid window 1 ч, reconciliation, подписанные медиа, retention/orphan media, лимит 429 по `platform:userId`, кеш профиля `users.get`, автомодерация и переключатели настроек админки (`/api/admin/settings`).
- `frontend/src/vk.test.ts`, `navigation.test.tsx`, `pages/CreatePage.test.tsx` — заморозка launch params, launch-параметр `hash`, события `VKWebAppChangeFragment`, hash-навигация, VK-тема, ротация `clientRequestId`.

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

Сервис `migrate` больше не под profile: `api` и `worker` зависят от его успешного завершения (`service_completed_successfully`). API и собранный фронтенд раздаются на `127.0.0.1:3001`. Для production поставьте HTTPS-прокси (nginx/Caddy) и укажите его URL в настройках VK Mini App. Для загрузки фото с мобильных устройств через nginx задайте запас по времени: `client_body_timeout 300s; send_timeout 300s; proxy_read_timeout 300s; proxy_send_timeout 300s;` (иначе медленная отправка оригинала фото обрывается `408/499`, и создание объявления не доходит до `/api/listings`). Фронтенд дополнительно сжимает фото до 2000px/JPEG перед отправкой, кеширует уже загруженные `assetId` для повтора и делает один повтор при сетевой ошибке.

## Staging checklist

1. В настройках VK: создано Mini App, заполнены URL для desktop/mobile web/mobile app в «Размещение», `VK_APP_ID` и `VK_APP_SECRET` совпадают, выбрано официальное сообщество и включён «Запуск приложения из сообщества», приложение доступно тестовой группе/администраторам.
2. Вход через VK Mini App (desktop iframe `vk.ru`/`vk.com` и мобильный WebView); прямая ссылка `VK_MINI_APP_URL#user=<id>` открывает профиль продавца; `hash=...` в launch params не ломает подпись; после навигации launch params остаются исходными.
3. Проверка токена VK API на реальном сообществе: `users.get`, `groups.isMember`, `photos.getWallUploadServer`/`saveWallPhoto`, `wall.post`, `wall.delete`, `wall.getById`; при необходимости задан `VK_GET_BY_ID_TOKEN`.
4. Создание объявления с фото и категорией; публикация в сообщество VK; при включённом MAX — кросспост и кнопка продавца `#user=`. Проверить `vkApiCallsMonth` в `/api/admin/stats`.
5. Жалобы до порога → объявление исчезает из поиска → approve → снова видно.
6. Hide и delete: пост удаляется, запись удаляется только после успешной delete-задачи; транзиентный сбой VK API → `failed` → cron-повтор; постоянная ошибка (например, 15/210/703) → `failed` с `permanent:` и записью в `admin_actions`, без бесконечных повторов.
7. Непубличные фото: без подписи 404, подписанный URL 200, истёкший/подделанный 404.
8. Тёмная тема VK (`VKWebAppUpdateConfig`) и safe-area на мобильном.
9. `migrate → api/worker`, `npm audit --omit=dev --audit-level=high` — 0 high, Docker build зелёный.

## Технический долг

- Legacy-таблицы MAX-эпохи (`sync_rules`, `vk_groups`, `processed_webhook_events`, `synced_messages`) не удаляются в этом цикле; `processed_webhook_events` очищается retention-джобой. Удаление — отдельным решением владельца.
- `admin_users.max_user_id` хранит VK user id несмотря на историческое имя; переименование в `vk_user_id` отложено как косметическое и рискованное для миграции.
- Токенная модель публикации в VK требует staging-проверки: документация VK сейчас не подтверждает ключ сообщества для `wall.post`/`photos.*`/`wall.getById`; возможные решения — `VK_GET_BY_ID_TOKEN`, верификация VK ID business и обращение в `devsupport@corp.vk.com`.
- Приложение работает в модели одного сообщества (`VK_GROUP_ID`); `vk_group_id`/`vk_viewer_group_role` из launch params пока не используются.
- Автоматический повтор публикации ограничен часовым окном `guid`; если VK создал пост, а ответ потерян, ручная перепубликация после часа может создать дубль — требуется отдельная дедупликация.
- `LICENSE` не выбран — решение владельца.

## Миграции

Миграции нумерованные и идемпотентные, применяются с advisory lock:

```bash
npm run db:migrate
npm run db:migrate:dry
```

Не сбрасывайте существующую схему деструктивно: добавляйте новые файлы `016_*.sql` и далее. `009_cleanup_legacy_columns.sql` можно отложить через `MIGRATE_SKIP_CLEANUP=true`. Миграция `012_backfill_sync_status.sql` только заполняет `sync_status` по `status` для старых строк (без destructive-операций), `013_vk_api_usage.sql` создаёт таблицу учёта месячных вызовов VK API `vk_api_usage_daily`, `014_app_settings.sql` — таблицу runtime-настроек админки `app_settings`, `015_vk_id_oauth.sql` — таблицы `vk_oauth_states` и `vk_user_tokens` (зашифрованные токены VK ID), `016_vk_id_state_binding.sql` — колонку `vk_oauth_states.initiated_by` (инициатор OAuth-потока).

## Безопасность

- Секреты и токены — только в окружении; `.env` не коммитится. В production задайте `VK_APP_SECRET`, `VK_ACCESS_TOKEN`, `ADMIN_TOKEN`, `SECRETS_KEY` (≥ 32 символов), `MEDIA_URL_SECRET`, `POSTGRES_PASSWORD`; `VK_GET_BY_ID_TOKEN`, `VK_ID_*` и MAX-переменные опциональны (при включённом VK ID — `VK_ID_REDIRECT_URI` с `https`).
- Подпись параметров запуска VK проверяется на сервере по параметрам `vk_` с URL-кодированием значений (как в документации VK); клиентский `vk_user_id` не является доказательством личности.
- CSP разрешает встраивание только на доменах VK (`vk.com`, `vk.ru`, `m.vk.ru`, `vk.me`, `vk-apps.com`).
- Внешние API в тестах замоканы.
- Публикация телефона возможна только при явном согласии (`phone_consent_at`).
- Доступ к медиа: публично — только `published + approved`; владелец и модерация получают подписанные HMAC-URL с TTL 1 ч.

Дополнительно: [SECURITY.md](SECURITY.md).