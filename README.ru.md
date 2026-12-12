<div align="center">

# Figma MCP Bridge

**AI-агент читает и правит файлы Figma, и на доступ к макетам нет лимитов API.**

[English](README.md) · **Русский**

[Быстрый старт](#быстрый-старт) · [Комментарии](#чтобы-агент-видел-комментарии) · [Что нового](#что-нового-в-этом-форке) · [Инструменты](#инструменты) · [Как это работает](#как-это-работает)

</div>

<br>

> **Основано на [gethopp/figma-mcp-bridge](https://github.com/gethopp/figma-mcp-bridge)** (лицензия MIT, © GETHOPP LTD, см. `LICENSE.md`). Это независимая доработка версии 0.0.25 с портом `set_reactions` из v0.0.29. Отличия от оригинала описаны в разделе [Что нового в этом форке](#что-нового-в-этом-форке). Оригинал развивается отдельно, и его обновления сюда не приходят автоматически.


> [!NOTE]
> Нужно десктопное приложение Figma (macOS/Windows). Браузерная Figma не умеет подключать плагины для разработки.

Другие Figma MCP-серверы, например [Figma-Context-MCP](https://github.com/GLips/Figma-Context-MCP/), упираются в [лимиты API](https://github.com/GLips/Figma-Context-MCP/issues/258) на бесплатных аккаунтах: 6 запросов в месяц, именно **в месяц**.

Figma MCP Bridge решает эту проблему. Это плагин плюс MCP-сервер, которые передают данные открытого документа Figma в AI-инструменты напрямую, без лимитов Figma API.

Можно подключить **несколько файлов Figma одновременно**: откройте плагин в каждом файле, и агент обратится к любому по `fileKey`.

Есть и **инструменты записи**, чтобы агент мог править файл. См. [Заметки о правке](#заметки-о-правке).

<br>

<br>

## Быстрый старт

Нужно: **десктопная Figma**, **[Node.js 18+](https://nodejs.org)** и AI-приложение с поддержкой MCP (Claude, Cursor и т. п.).

<br>

### Простой путь: пусть сделает агент

Отправьте агенту этот текст:

> Установи Figma MCP Bridge из https://github.com/kinnightt/figma-mcp-bridge. Следуй AGENTS.md из этого репозитория и в конце по шагам напиши, что мне нужно нажать самому.

Агент поставит сервер, но **не может добавить плагин в Figma и перезапустить ваше AI-приложение: эти два шага за вами.** Он должен показать вам файл плагина и дать полный путь к нему. Если не показал, спросите: «Где лежит manifest.json плагина? Открой мне эту папку».

<br>

### Вручную

**1. Скачайте** репозиторий (`git clone https://github.com/kinnightt/figma-mcp-bridge.git` или кнопка **Code → Download ZIP** и распаковать). Положите папку в постоянное место: если её переместить или удалить, мост перестанет работать.

**2. Установите сервер** (в терминале, внутри папки):

```bash
cd server && npm install && npm run build
```

**3. Добавьте сервер в AI-приложение.** Подставьте настоящий полный путь к папке:

```json
{
  "mcpServers": {
    "figma-bridge": {
      "command": "node",
      "args": ["/полный/путь/к/figma-mcp-bridge/server/dist/index.js"]
    }
  }
}
```

В Claude Code то же самое делает одна команда: `claude mcp add figma-bridge -- node /полный/путь/к/figma-mcp-bridge/server/dist/index.js`.

В **ChatGPT на компьютере и Codex** настройки выглядят иначе. Откройте **Settings → MCP servers → Add server → STDIO**, укажите команду `node`, аргументом путь к `server/dist/index.js`, затем нажмите **Save** и **Restart**. Или добавьте в `~/.codex/config.toml`:

```toml
[mcp_servers.figma-bridge]
command = 'node'
args = ['/полный/путь/к/figma-mcp-bridge/server/dist/index.js']
```

Затем начните новый чат: по команде `/mcp` в списке должен быть `figma-bridge`. Веб-версия ChatGPT локальные серверы не использует.

**На Windows**, если приложение не находит `node`, укажите полный путь к `node.exe` (его покажет `where node`), а в JSON пишите обратные слэши дважды (`C:\\Users\\...`). На Windows мост пока не проверялся.

**4. Добавьте плагин в Figma** (один раз). Собирать ничего не нужно. В десктопной Figma откройте любой файл, затем `Plugins → Development → Import plugin from manifest…` и выберите `plugin/manifest.json` из скачанной папки.

**5. Полностью закройте AI-приложение и откройте снова** (на macOS: Cmd+Q, а не просто крестик окна).

**6. Запустите плагин** в Figma: `Plugins → Development → Figma MCP Bridge`. Должно быть написано **Connected**. Теперь спросите агента, например: «что сейчас выделено в Figma?».

При первом запуске окно плагина свёрнуто, стрелка его разворачивает. Чтобы работать с несколькими файлами, запустите плагин в каждом.

<br>

### Уже стоит старая версия?

Попросите агента: «Обнови Figma MCP Bridge из https://github.com/kinnightt/figma-mcp-bridge по AGENTS.md, у меня уже есть старая копия». Вручную: положите новую версию в отдельную папку, в настройках AI-приложения переведите запись `figma-bridge` на неё, закройте приложение, затем в Figma уберите старый плагин из списка разработки и импортируйте новый `plugin/manifest.json`. Старую папку удаляйте, когда всё заработает.

<br>

### Написано «Disconnected»

**«Сервер запущен» значит просто «ваше AI-приложение открыто». «Сервер не запущен» значит, что оно закрыто.** Плагин подключается сам, поэтому обычно достаточно открыть AI-приложение. Проверьте по порядку:

**Не запускайте руками команды и скрипты, чтобы изменения попали в Figma.** Если агент об этом просит, значит сервер не добавлен в ваше AI-приложение: вернитесь к шагу 3.

1. **Откройте AI-приложение.** Уже открыто? Полностью перезапустите его и подождите несколько секунд. Обычно этого достаточно.
2. Откройте чат и попросите «покажи подключённые файлы Figma»: некоторые приложения запускают MCP-серверы только при первом обращении.
3. Проверьте, что сервер есть в настройках MCP и не помечен как ошибочный. Частые причины: неверный путь, не выполнен `npm run build`, приложение не находит `node` (укажите полный путь, его покажет `which node`).
4. Закройте другие приложения, где работает старая копия figma-bridge, и повторите шаг 1.
5. Не помогло? Отправьте агенту точный текст ошибки.

<br>

<br>

## Чтобы агент видел комментарии

Оставляйте комментарии в Figma как обычно, а агент прочитает их сам: копировать их в чат не нужно. Работает и на бесплатном тарифе. Один раз нужен токен:

1. В Figma нажмите на своё имя (слева сверху) → **Settings → Security → Personal access tokens → Generate new token**.
2. Дайте право **file_comments:read** (только чтение комментариев) и скопируйте токен. Его показывают один раз.
3. Откройте MCP-конфиг вашего AI-приложения и добавьте токен рядом с сервером. **Впишите его туда сами, не присылайте в чат:**

```json
{
  "mcpServers": {
    "figma-bridge": {
      "command": "node",
      "args": ["/полный/путь/к/figma-mcp-bridge/server/dist/index.js"],
      "env": { "FIGMA_TOKEN": "ваш-токен" }
    }
  }
}
```

4. Полностью закройте AI-приложение и откройте снова.
5. В Figma нажмите **Share → Copy link** и скажите агенту: «прочитай комментарии в этом файле: <ссылка>».

На бесплатном тарифе и View-местах Figma даёт около 5 запросов комментариев в минуту.

<br>

<br>

## Что нового в этом форке

- **3D-перспектива** для слоёв и фреймов
- **Auto layout по умолчанию**: без фоновых прямоугольников
- **Намного меньше запросов**: пакеты, целые деревья и скриншот за один вызов
- **Комментарии**: агент читает их сам

<br>

### 1. 3D-перспектива (`set_3d`)
Поддержка бета-API Figma: `scene3d` (перспектива контейнера), `transform3d` (поза слоя) и `transformOrigin` (точка поворота).

```json
{"tool":"set_3d","nodeIds":["1:2"],"transform3d":{"rotateY":30,"translateZ":40},"parentPerspective":800}
```

- `transform3d`: `translateZ`, `rotateX`, `rotateY`, `rotateZ`, `backfaceVisible`, `visible`. Непереданные поля сохраняются, `null` убирает эффект.
- `scene3d` (только FRAME, COMPONENT, INSTANCE): `perspective` в пикселях (меньше = сильнее, `-1` = выключено), `preserve3d`. `null` убирает сцену.
- `transformOrigin`: число = проценты, `{unit:"PIXELS", value}` = пиксели.
- `parentPerspective`: сокращение, ставит перспективу на родителя каждого узла.
- В `build_tree` узлы принимают те же поля `transform3d`, `transformOrigin`, `scene3d`; они применяются после создания детей. `get_node` и снимки возвращают эти поля, если они заданы.

<br>

### 2. Auto Layout прямо в `create_frame`
Фрейм создается сразу с нужными свойствами:
- `layoutMode`: `"HORIZONTAL"` | `"VERTICAL"` | `"NONE"`
- `itemSpacing`, `paddingTop`, `paddingRight`, `paddingBottom`, `paddingLeft`
- `primaryAxisAlignItems`, `counterAxisAlignItems`, `primaryAxisSizingMode`, `counterAxisSizingMode`
- `cornerRadius`, `clipsContent`, `constraints`

Агенту сказано собирать всё на auto layout и никогда не рисовать отдельный прямоугольник вместо фона: заливка ставится на сам фрейм. Эти правила получает любое AI-приложение при подключении, а ещё они лежат скиллом в `skills/figma-bridge-design/` (для Claude Code скопируйте папку в `~/.claude/skills/`). Попросите иначе, и агент сделает по-вашему.

<br>

### 3. Пакетный исполнитель `batch_execute`
Позволяет выполнить десятки операций создания/изменения за один сетевой запрос к песочнице Figma:
```json
{
  "tool": "batch_execute",
  "params": {
    "operations": [
      { "tool": "create_frame", "params": { "name": "Card", "width": 400, "height": 300 } },
      { "tool": "create_text", "params": { "characters": "Hello", "fontSize": 24 } }
    ]
  }
}
```

<br>

### 4. `build_tree`: вложенное дерево одним вызовом
Принимает дерево `{ type, ...параметры, children: [...] }`, где `type` — `FRAME`, `TEXT`, `RECTANGLE`, `ELLIPSE` или `LINE`, а остальные поля — параметры соответствующих `create_*`. Дополнительно у любого узла можно задать `layoutSizingHorizontal` / `layoutSizingVertical` (`FILL`, `HUG`, `FIXED`), они применяются после добавления в родителя. Лимит — 500 узлов за вызов. Если сервер не объявляет `build_tree` отдельным инструментом, вызывайте его как операцию внутри `batch_execute` (`{ "tool": "build_tree", "params": { "tree": {...} } }`).

<br>

### 5. Ссылки между операциями в `batch_execute` (`as` и `$alias`)
Операция может получить имя через `as`, а следующие операции подставляют её результат строкой `"$alias"` (id) или `"$alias.field"` (любое поле ответа, например `"$card.width"`). Так одним вызовом собирается вложенная структура:
```json
{
  "tool": "batch_execute",
  "params": {
    "operations": [
      { "tool": "create_frame", "as": "card", "params": { "name": "Card", "width": 400, "height": 300, "layoutMode": "VERTICAL" } },
      { "tool": "create_text", "params": { "parentId": "$card", "characters": "Hello", "fontSize": 24 } }
    ]
  }
}
```
- При первой ошибке батч останавливается, в ответе есть `failedAtIndex`. Чтобы продолжать после ошибок, передайте `continueOnError: true`.
- В конце батча подсвечиваются созданные ноды (отключается `highlight: false`).

<br>

### 6. Скриншот прямо в ответе (`returnScreenshot`)
`build_tree`, `batch_execute`, `patch_nodes` и `get_design_context` принимают `returnScreenshot: true` (или `{ nodeId, maxSide, topLevel }`) и возвращают маленький JPG результата (длинная сторона до 800 px) как настоящую картинку, а не base64-текст. Агент сразу видит, что получилось, без отдельного `get_screenshot`. Для `batch_execute` и `patch_nodes` по умолчанию снимается верхний фрейм последнего созданного (изменённого) узла, для `build_tree` корень дерева. `get_screenshot` теперь тоже отдаёт PNG/JPG картинками (SVG и PDF остаются base64-текстом). Неудачный снимок никогда не ломает саму правку.

<br>

### 7. Мгновенный поиск нод `find_nodes` (Fast Selector)
Вместо выгрузки мегабайтов всей сцены ради поиска пары слоёв:
```json
{
  "tool": "find_nodes",
  "params": {
    "name": "14",
    "type": "FRAME",
    "query": "текст внутри"
  }
}
```
Для поиска по `type` использует нативный `findAllWithCriteria`, без `type` обходит дерево и останавливается, как только набран `limit`.

<br>

### 8. Легковесный каркас сцены `get_slim_summary`
Возвращает структуру страницы (ID, типы, bounds, тексты и childCount) с жесткой отсечкой на заданной глубине `depth`. Весит в 50 раз меньше `get_document` и не засоряет контекст LLM.

<br>

### 9. `get_design_context`: чтение дизайна одним вызовом
Принимает `nodeIds` (по умолчанию выделение или страница), `depth`, `screenshot` и `includeLinks`. Для каждого узла отдаёт границы, заливки, обводки, типографику, настройки auto layout и блок `links`: имена применённых стилей (`fillStyle`, `textStyle`, ...), привязанные переменные (`variables: { fills: "color/bg" }`) и для инстансов их компонент с текущими свойствами.

<br>

### 10. Комментарии (`get_comments`)
Plugin API комментарии не отдаёт, поэтому инструмент ходит в REST API Figma и работает без запущенного плагина. Возвращает треды с ответами и `nodeId` слоя, к которому привязан комментарий (для комментария на пустом холсте только `canvasPosition`). Решённые треды скрыты, пока не передан `includeResolved: true`.

- Нужен персональный токен с правом `file_comments:read` в `env` сервера: `"FIGMA_TOKEN": "..."`. Токен вписывайте в конфиг сами, не в чат; он уходит только на `api.figma.com`.
- `fileUrl`: ссылка из Share > Copy link. `fileKey` из `list_files` здесь не подходит.
- Для View/Collab и бесплатного тарифа Figma даёт около 5 запросов в минуту.

<br>

### 11. Компоненты, переменные и стили
- `create_component` (из готовых фреймов `nodeIds` или пустой), `create_component_set` (варианты), `create_instance` (`componentId`/`componentKey`, `properties`, `textOverrides` по имени слоя).
- `create_variables`: коллекция с режимами и переменными одним вызовом (COLOR как hex, FLOAT, STRING, BOOLEAN, значения по режимам, `aliasOf`). Повторный вызов обновляет, а не дублирует.
- `bind_variables`: привязка переменной к `fills`/`strokes` или к полю узла (`cornerRadius`, `itemSpacing`, `paddingLeft`, `width`, ...); `variable: null` снимает привязку.
- `create_styles` (PAINT, TEXT, EFFECT: по значениям или копией с узла `fromNodeId`) и `apply_styles` (по id или точному имени стиля).
- В `build_tree` добавились типы `COMPONENT` и `INSTANCE`, а у любого узла поля `styles: { fill, stroke, text, effect }` и `variables: { fills: "color/bg", cornerRadius: "radius/md" }`. Все новые инструменты работают и внутри `batch_execute`.

<br>

### 12. Прототипные связи (`set_reactions`)
Из оригинала (`gethopp/figma-mcp-bridge`, v0.0.29) перенесён один инструмент, аналога которому у нас не было: `set_reactions` расставляет прототипные взаимодействия на узле (клик, наведение, таймер → переход, оверлей, назад, ссылка, переменные). Он заменяет все реакции узла; в ответе есть `previousReactions`, чтобы откатить. Пример:

```json
{"nodeId":"1:2","reactions":[{"trigger":{"type":"ON_CLICK"},"actions":[{"type":"NODE","destinationId":"3:4","navigation":"NAVIGATE","transition":null}]}]}
```

Остальные новинки оригинала (`apply_paint_style`, `create_component_from_node`, `combine_as_variants`) не берём: у нас есть `apply_styles`, `create_component` и `create_component_set`.

<br>

### 13. Продвинутая типографика и двухцветный текст
- `letterSpacing`: трекинг в процентах или пикселях (например, `-2` или `{"value": -2, "unit": "PERCENT"}`).
- `lineHeight`: интерлиньяж (например, `90`, `{"value": 90, "unit": "PERCENT"}` или `{"unit": "AUTO"}`).
- `constraints`: привязки `{ horizontal: "CENTER", vertical: "CENTER" }`.
- `styledRuns`: посимвольное форматирование внутри одного слоя:
  ```json
  "styledRuns": [
    { "start": 0, "end": 20, "fillHex": "#808080" },
    { "start": 20, "end": 50, "fillHex": "#ffffff", "fontWeight": 700 }
  ]
  ```

<br>

### 14. Поддержка вариативных шрифтов (Variable Fonts)
В `create_text` и `set_text_properties` теперь можно передавать:
- `fontWeight`: число (например, `494` для TT Hoves Pro Variable, `700`, `300`).
- `variationSettings`: объект с точными осями, например `{"wght": 494, "wdth": 110, "slnt": 0}`.
- Автоматическое кэширование загруженных шрифтов (исключает повторные микрофризы `loadFontAsync`).

<br>

### 15. Лёгкие ответы и флаги производительности
- Скрытые слои (`visible: false`) попадают во все деревья: `get_document`, `get_selection`, `get_node`, `get_design_context`, `get_slim_summary`. У каждого узла в `get_slim_summary` есть поле `visible`, в остальных оно лежит в `styles.visible`. Опции для отключения нет.
- `patch_nodes` по умолчанию возвращает компактный снапшот (id, имя, тип, позиция, размер, текст). Полный снапшот: `returnSnapshot: "full"`, без снапшота: `returnSnapshot: false`.
- В начале `plugin/src/main/code.ts` есть два переключателя: `SKIP_INVISIBLE_INSTANCE_CHILDREN` (по умолчанию `false`, скрытые дети инстансов видны; `true` ускоряет обход больших файлов, но невидимые дети инстансов не попадают в поиск) и `AUTO_HIGHLIGHT_ON_REQUEST` (подсветка на каждый запрос, по умолчанию выключена). Всплывающие уведомления Figma («✅ MCP: … мс», «❌ …», «в работе») убраны полностью: ошибки и так возвращаются агенту в ответе.
- Если порт 1994 занимает устаревшая копия сервера (другое приложение или окно с figma-bridge), новый сервер работает как ведомый, а старый отбрасывает незнакомые параметры (`returnScreenshot`, `screenshot`, `includeLinks`). Новый сервер сам это замечает по версии протокола в `/ping` и добавляет к ответам строку `WARNING` и запись в stderr.

<br>

### 16. Уступка порта более новой версии
Раньше, если порт 1994 держал старый сервер (другое окно или клиент), новый лишь выводил предупреждение, и новые параметры молча отбрасывались. Теперь протокол 3: лидер принимает `POST /handover` от процесса с более новым протоколом, уступает порт, а новый процесс его занимает (около 3–5 секунд, плагин переподключается сам). Запрос принимается только с этого компьютера и не из браузера. Лидеры протокола 2 и старше этого не умеют: для них по-прежнему нужно закрыть клиент вручную.

<br>

### 17. Сервер в этом форке (`server/`)
Серверная часть теперь лежит в репозитории. Относительно оригинала в ней:
- схемы `create_frame` и `create_text` пропускают поля, которые уже умеет плагин: auto layout, вариативные шрифты (`fontWeight`, `variationSettings`), `letterSpacing`, `lineHeight`, `leadingTrim`, `constraints`, `styledRuns`. Раньше сервер молча отбрасывал их до плагина;
- новые инструменты `batch_execute`, `build_tree`, `patch_nodes`, `find_nodes`, `get_slim_summary`;
- переменная `FIGMA_BRIDGE_TIMING=1` печатает в stderr время каждого запроса (сервер → плагин → сервер). По ней видно, где уходит время: в плагине или вне него.

Сборка и подключение (одна команда на сборку):
```bash
cd "/path/to/figma-mcp-bridge/server" && npm install && npm run build
```
```json
{
  "figma-bridge": {
    "command": "node",
    "args": ["/path/to/figma-mcp-bridge/server/dist/index.js"],
    "env": { "FIGMA_BRIDGE_ENABLE_RUN_SCRIPT": "1", "FIGMA_BRIDGE_TIMING": "1" }
  }
}
```
После смены конфигурации перезапустите AI-инструмент.

<br>

### 18. Исходники плагина
`plugin/src` снова в репозитории (взяты из оригинала v0.0.25), все наши правки перенесены в них. Плагин собирается так: `cd plugin && npm install && npm run build`. Не правьте `plugin/dist/code.js` руками. Проверка типов (`npx tsc --noEmit -p .`) пока показывает ошибки в перенесённом коде без типов; на сборку они не влияют.

<br>

<br>

## Инструменты

<details>
<summary><b>Показать все инструменты</b></summary>

| Инструмент | Что делает |
| --- | --- |
| `list_files` | Список подключённых файлов Figma |
| `get_document` | Дерево текущей страницы |
| `get_selection` | Выделенные узлы |
| `get_node` | Узел по ID (формат `4029:12345`) |
| `get_slim_summary` | Лёгкий каркас страницы (ID, типы, bounds, текст) до заданной глубины |
| `find_nodes` | Быстрый поиск слоёв по имени, типу и/или тексту |
| `get_design_context` | Дерево с ограничением глубины для понимания дизайна |
| `get_comments` | Комментарии файла через REST API (нужен `FIGMA_TOKEN`) |
| `get_prototype_connections` | Прототипные взаимодействия узла и его потомков |
| `trace_prototype_flow` | Трассировка переходов между экранами |
| `get_styles` | Локальные стили: заливки, текст, эффекты, сетки |
| `get_metadata` | Имя файла, страницы, текущая страница |
| `get_variable_defs` | Коллекции переменных, режимы и значения |
| `get_screenshot` | Экспорт узлов в PNG/SVG/JPG/PDF |
| `save_screenshots` | Экспорт и сохранение скриншотов на диск |
| `get_motion_styles`, `get_node_motion`, `apply_animation_style`, `remove_animation_style`, `apply_manual_keyframe_track`, `remove_manual_keyframe_track`, `set_timeline_duration` | Анимации (бета) |
| `batch_execute` | Много операций за один запрос, со ссылками `as` / `$alias` |
| `patch_nodes` | Много правок свойств за один вызов, с компактным снимком |
| `build_tree` | Вложенное дерево (фреймы, текст, фигуры, компоненты, инстансы) за один вызов |
| `create_page`, `create_frame`, `create_section`, `create_text`, `create_shape`, `create_shape_with_text`, `create_image`, `create_svg`, `create_sticky`, `create_connector` | Создание страниц, фреймов, секций, текста, фигур, картинок, SVG, стикеров и коннекторов (часть только для FigJam) |
| `import_html_layers` | Пакетный импорт дерева слоёв html-figma (JSON) |
| `create_component`, `create_component_set`, `create_instance` | Компоненты, наборы вариантов, инстансы |
| `create_variables`, `bind_variables` | Переменные и привязка их к заливкам и полям узла |
| `create_styles`, `apply_styles` | Создание и применение стилей |
| `set_node_visibility`, `set_node_properties`, `set_text_content`, `set_text_properties` | Видимость, свойства, содержимое и свойства текста |
| `set_solid_fill`, `set_gradient_fill`, `set_effects`, `set_stroke_properties` | Заливки, градиенты, эффекты, обводки |
| `set_auto_layout` | Настройка auto layout |
| `set_3d` | 3D-перспектива (бета-API) |
| `set_reactions` | Прототипные реакции на узле |
| `duplicate_nodes`, `duplicate_with_offset` | Дублирование узлов |
| `fit_to_content`, `distribute_horizontally`, `distribute_vertically`, `align_to_grid`, `place_below`, `place_right_of` | Размеры секций, распределение, привязка к сетке, размещение рядом |
| `reparent_nodes`, `group_nodes`, `ungroup_node` | Перенос, группировка и разгруппировка |
| `set_selection`, `scroll_and_zoom_into_view` | Выделение и показ узлов во вьюпорте (работают и в Dev Mode) |
| `delete_nodes` | Удаление узлов, только с `confirm: true` |
| `run_script` | JavaScript в песочнице плагина (по умолчанию выключен) |

Все инструменты принимают необязательный `fileKey`, когда подключено несколько файлов. Список файлов и их ключи даёт `list_files`.

Полные описания параметров лежат в схемах инструментов: их видит ваш AI-инструмент. Английская таблица с короткими описаниями есть в [README.md](README.md#available-tools).

</details>

<br>

### Заметки о прототипе

<details>
<summary><b>Показать заметки</b></summary>

- Инструменты прототипа только читают и недоступны в FigJam. `includePrototype: true` в `get_node` добавляет те же взаимодействия.
- Реакции отдаются как есть из Figma, а цели, переменные и режимы заменены именами.
- Рёбра потока перечисляют условия ветвления `conditions` от внешнего к внутреннему (`null` означает ветку else).
- `AFTER_TIMEOUT` измеряется в секундах (например, `0.8` для 800 мс).

</details>

<br>

### Заметки о правке

<details>
<summary><b>Показать заметки</b></summary>

- Инструменты правки работают, только если плагин открыт в редакторе дизайна (в Dev Mode возвращается понятная ошибка).
- В **FigJam** доступны инструменты чтения и часть инструментов записи (текст, фигуры, стикеры, коннекторы, секции, дублирование, размещение, удаление). Auto layout и анимации возвращают понятную ошибку.
- `set_text_content` и `set_text_properties` правят TEXT-узел или текстовый подслой стикера / SHAPE_WITH_TEXT в FigJam. Выравнивание и авторазмер работают только для TEXT-узлов.
- `set_node_properties` принимает `nodeId` или массив `nodeIds`, чтобы применить одни и те же свойства к нескольким узлам.
- `set_auto_layout` работает с фреймами; у SECTION нет auto layout в API Figma, будет явная ошибка.
- `fit_to_content` работает только с SECTION: сдвигает детей и меняет размер секции под `padding`.
- У текущего пользователя должно быть право редактировать файл.
- `delete_nodes` намеренно закрыт флагом `confirm: true`.
- `run_script` выполняет произвольный JavaScript в открытом файле, поэтому выключен, пока сервер не запущен с `FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1`. Код выполняется как тело async-функции с `figma` в области видимости; результат `return` должен сериализоваться в JSON. Код с `.remove()` отклоняется без `allowRemove: true`; это защита от случайных удалений, а не граница безопасности. Сервер перестаёт ждать через 3 минуты, но скрипт в бесконечном цикле держит плагин занятым до его закрытия.
- При правке текста шрифты узла подгружаются автоматически; новый текст по умолчанию `Inter Regular`.
- `create_image` читает локальные пути относительно рабочей папки сервера, `create_svg` принимает SVG-разметку или локальный файл внутри рабочей папки сервера (до 2 МиБ).
- `import_html_layers` берёт JSON из `htmlToFigma()` библиотеки [html-figma](https://github.com/sergcen/html-to-figma). Путь не должен выходить за рабочую папку сервера. Всё попадает в один фрейм-обёртку, а в ответе `layerCount` и `expectedLayerCount` показывают неполный импорт.
- `create_page` возвращает ID новой страницы; передайте его как `parentId` в `create_frame` / `create_text` / `create_shape` / `create_image`, чтобы работать на этой странице без переключения редактора.

</details>

<br>

### Включение `run_script`

Добавьте `FIGMA_BRIDGE_ENABLE_RUN_SCRIPT` в `env` сервера в MCP-конфигурации и перезапустите AI-инструмент:

```json
{
  "figma-bridge": {
    "command": "node",
    "args": ["/path/to/figma-mcp-bridge/server/dist/index.js"],
    "env": {
      "FIGMA_BRIDGE_ENABLE_RUN_SCRIPT": "1"
    }
  }
}
```

Если мост запускают несколько AI-инструментов сразу, задайте переменную в каждом. С Figma общается один процесс моста, и он отклоняет `run_script`, если запущен без переменной.

<br>

### Что можно построить

Агент может собирать целые экраны и небольшие дизайн-системы: вложенные раскладки с auto layout, текст с вариативными шрифтами и стилями по участкам, компоненты с вариантами и инстансами, переменные, привязанные к заливкам и размерам, общие стили, 3D-перспективу и прототипные связи. Результат можно проверить скриншотом в том же ответе. Булевы операции над векторами пока не поддерживаются.

<br>

<br>

## Разработка

Нужны Node.js 18+ и npm.

```bash
git clone https://github.com/kinnightt/figma-mcp-bridge.git
cd figma-mcp-bridge
(cd server && npm install && npm run build)
(cd plugin && npm install && npm run build)
```

`plugin/dist/` лежит в репозитории, так что плагин можно подключить и без сборки. После смены конфигурации перезапускайте AI-инструмент.

<br>

<br>

## Структура

<details>
<summary><b>Показать структуру папок</b></summary>

```
figma-mcp-bridge/
├── plugin/
│   ├── manifest.json
│   ├── src/
│   │   ├── main/        # код плагина в Figma (code.ts, serializer.ts, prototype.ts)
│   │   ├── ui/          # окно плагина (React)
│   │   └── html-figma/  # импорт HTML в слои Figma
│   └── dist/            # сборка плагина (npm run build)
└── server/
    └── src/
        ├── index.ts      # точка входа
        ├── bridge.ts     # WebSocket-мост к плагину
        ├── leader.ts     # лидер: HTTP-сервер + мост
        ├── follower.ts   # ведомый: пересылает запросы лидеру по HTTP
        ├── node.ts       # переключение ролей лидер/ведомый
        ├── election.ts   # выбор лидера, проверка здоровья, уступка порта
        ├── tools.ts      # описания MCP-инструментов
        ├── schema.ts     # схемы входных данных и проверка
        ├── comments.ts   # get_comments (REST API Figma)
        └── types.ts      # общие типы
```

</details>

<br>

<br>

## Как это работает

Два компонента:

1. **Плагин Figma** запускается в нужном файле и отдаёт серверу данные документа и выполняет его правки.
2. **MCP-сервер** держит реестр WebSocket-подключений по `fileKey`, поэтому можно подключить несколько файлов. Он принимает подключения плагинов, направляет вызовы инструментов в нужный файл, возвращает ответы AI-клиенту и выбирает лидера (с плагином может говорить только один процесс, поэтому остальные работают как ведомые и пересылают ему запросы по HTTP `/rpc`; если лидер пропал, ведомый берёт порт на себя).

Лидер слушает только `127.0.0.1`. У его эндпоинтов нет аутентификации, поэтому другие машины сети не должны до них дотягиваться. Если плагин работает на другом хосте (виртуальная машина, контейнер), задайте `FIGMA_BRIDGE_HOST=0.0.0.0` (или `::`) в окружении сервера и делайте это только в доверенной сети.

Схема обмена (ASCII-диаграмма) есть в английской версии: [How it works](README.md#how-it-works).
