# Meridian Commerce

متجر إلكتروني موزّع للتعلّم والعرض الجامعي. يضم واجهة عميل ولوحة إدارة، وخدمة مخزون، وعمّالاً للطلبات والإشعارات، ولوحة مراقبة تعرض ما يحدث عبر الخدمات.

## University Documentation — Arabic

| الوثيقة | المحتوى | التحميل |
|---|---|---|
| [العرض العربي للمشروع](docs/university/02_Meridian_Commerce_Presentation_AR.pdf) | 20 شريحة تشرح رحلة الشراء والمعمارية والمقاييس والتنبيهات بأمثلة من التشغيل الفعلي. | [تحميل PDF](https://raw.githubusercontent.com/Nasseb-baz/meridian-commerce/main/docs/university/02_Meridian_Commerce_Presentation_AR.pdf) |
| [الدليل التقني والعرض الحي والمناقشة](docs/university/03_Meridian_Commerce_Complete_Guide_AR.pdf) | 96 صفحة تغطي المتطلبات 1–6، وجولة في الشيفرة، وخطوات العرض بالصور، و96 سؤالاً للمناقشة. | [تحميل PDF](https://raw.githubusercontent.com/Nasseb-baz/meridian-commerce/main/docs/university/03_Meridian_Commerce_Complete_Guide_AR.pdf) |

افتح اسم الوثيقة للمعاينة في GitHub. يتضمن ملف PDF نفسه الخط العربي. أُعدّت الوثيقتان من الإصدار `34df36b41420fa9e8072de75eb798c03176d7113`، وقد تظهر فيهما تسمية الفرع ومسار العمل في يوم التقاط الأدلة. استخدم أوامر التشغيل أدناه لهذه النسخة.

## المتطلبات 1–6

| المتطلب | ما ستجده |
|---|---|
| 1. الواجهة والأمان | REST API ومصادقة JWT وصلاحيات عميل ومشرف. كتالوج وسلة وطلبات وإدارة منتجات وصور. |
| 2. المخزون | خدمة Python تتلقى طلبات الحجز والتحرير عبر gRPC. |
| 3. أداء القراءة | Redis للكتالوج، وETag، ونسخة MySQL للقراءة تتحقق من GTID، وفهارس اختيارية للقياس. |
| 4. العمل غير المتزامن | Transactional Outbox وRabbitMQ والعمّال، وإشعارات Reverb الحية وبريد محلي في Mailpit. |
| 5. التوزيع | HAProxy أمام ثلاث نسخ Laravel مع فحوص الجاهزية وتجربة توقف واستعادة. |
| 6. المراقبة وقابلية الرصد | Prometheus وGrafana وAlertmanager وLoki وAlloy، وسجلات JSON مرتبطة بمعرّف واحد، ومركز Testing & Demo Center. |

### المعمارية

```mermaid
flowchart LR
    UI["المتجر ولوحة الإدارة"] --> H["HAProxy"]
    H --> A["Laravel ×3"]
    A --> P[("MySQL الأساسي")]
    A --> R[("MySQL نسخة قراءة")]
    A --> C[("Redis")]
    A <-->|gRPC| I[("Python Inventory")]
    P --> O["ناشر Outbox"]
    O --> Q["RabbitMQ"]
    Q --> W["العمّال ×3"]
    W --> B["Reverb"]
    H <-->|WebSocket| B
    W --> M["Mailpit"]
    A --> S["Prometheus"]
    Q --> S
    S --> G["Grafana"]
    S --> T["Alertmanager"] --> M
    A -. JSON .-> L["Alloy"]
    I -. JSON .-> L
    O -. JSON .-> L
    W -. JSON .-> L
    L --> K["Loki"] --> G
```

[المعمارية التفصيلية](docs/requirement-6/ARCHITECTURE.md) · [بنود القبول وأدلتها](docs/requirement-6/REQUIREMENTS_CHECKLIST.md) · [نتائج التحقق في المتصفح](docs/web-demo/RESULTS_AR.md)

## جهّز جهازك

ثبّت Git وDocker Compose وMake وPython 3.9+ و`openssl` و`curl`. تحتاج تجارب الحمل وWebSocket إلى `k6`، ويحتاج الأمران `make load` و`make failover` إلى `jq` أيضاً. يحتاج التحقق الآلي من المتصفح Node.js 22 وnpm فقط على المضيف. يبني Docker اعتماديات PHP وComposer وVite وخدمة Python داخل الصور.

| البيئة | الإعداد |
|---|---|
| **macOS Apple Silicon** | ثبّت Docker Desktop لشرائح Apple وافتحه حتى يعمل المحرّك. توفر Apple Command Line Tools أدوات Git وMake. جرى التحقق على ARM64. [Docker Desktop for Mac](https://docs.docker.com/desktop/setup/install/mac-install/) |
| **Windows** | استخدم Docker Desktop مع WSL 2 وتكامل Docker في توزيعتك، وشغّل أوامر Bash وMake من طرفية التوزيعة. التشغيل الكامل لهذا الإصدار لم يُختبر على Windows. [Docker Desktop for Windows](https://docs.docker.com/desktop/setup/install/windows-install/) · [تكامل WSL 2](https://docs.docker.com/desktop/features/wsl/) |
| **Linux** | ثبّت Docker Engine وملحق Compose أو Docker Desktop. لم يُختبر هذا الإصدار على مضيف Linux مستقل. مشغّل اختبارات الواجهة يتحقق من Docker Desktop والسياق `desktop-linux`، لذلك نفّذ اختبارات CLI إذا كنت تستعمل Docker Engine مباشرة. [Docker Engine](https://docs.docker.com/engine/install/) · [Docker Compose](https://docs.docker.com/compose/install/) |

تأكد من أن `docker info` و`docker compose version` يعملان، وأن المنافذ المحلية `8000` و`3000` و`9090` و`9093` و`15672` و`8025` و`3100` و`12345` متاحة. يحتاج مشغّل الاختبارات إلى `7316` أيضاً. أول بناء ينزّل الصور والاعتماديات ويستغرق وقتاً أطول.

## من الاستنساخ إلى أول طلب

```sh
git clone https://github.com/Nasseb-baz/meridian-commerce.git
cd meridian-commerce
./scripts/local-env.sh
make up
make seed
make health
```

- يولّد `scripts/local-env.sh` ملف `.env` الخاص بجهازك من [قالب البيئة](.env.example). يستدعيه `make up` تلقائياً. احتفظ بالملف محلياً مع وحدات التخزين حتى تظل بيانات اعتماد MySQL وRabbitMQ متطابقة.
- يبني `make up` التطبيق والمخزون ويبدأ الخدمات. تطبّق مهمة `app-migrate` ترحيلات MySQL، وتجهز `replica-setup` نسخة القراءة. انتهاء هاتين المهمتين بالرمز `0` متوقّع.
- ينشئ `make seed` حسابَي العرض ومنتجات مصوّرة وطلبات عيّنة. سجّل الدخول من واجهة المتجر. يختلف اسم الحساب وصلاحياته حسب الدور.

| الحساب | كلمة المرور المحلية |
|---|---|
| `admin@demo.com` | قيمة `DEMO_ADMIN_PASSWORD` في `.env` |
| `customer@demo.com` | قيمة `DEMO_CUSTOMER_PASSWORD` في `.env` |

للعرض من المتصفح شغّل `make web-demo-start` في طرفية المضيف من جذر المستودع، ثم ادخل كمشرف وافتح **Testing & Demo Center**. يستخدم المشغّل Python وDocker CLI وMake و`k6` على المضيف ويعمل على العنوان المحلي `127.0.0.1:7316`. استخدم `make web-demo-stop` لإيقافه بعد العرض.

### العناوين

| الواجهة | العنوان |
|---|---|
| المتجر | [localhost:8000](http://localhost:8000/) |
| تسجيل الدخول ولوحة الإدارة | [localhost:8000/dashboard](http://localhost:8000/dashboard) |
| OpenAPI | [localhost:8000/docs/index.html](http://localhost:8000/docs/index.html) |
| الجاهزية | [localhost:8000/ready](http://localhost:8000/ready) |
| Grafana | [localhost:3000/d/commerce-req6](http://localhost:3000/d/commerce-req6) |
| Prometheus | [localhost:9090/targets](http://localhost:9090/targets) |
| Alertmanager | [localhost:9093](http://localhost:9093) |
| RabbitMQ | [localhost:15672](http://localhost:15672)، المستخدم `commerce` وكلمة المرور `RABBITMQ_PASSWORD` من `.env` |
| Mailpit | [localhost:8025](http://localhost:8025) |

## الاختبارات والعرض الحي

```sh
make test           # PHPUnit مع SQLite مؤقتة وgRPC على شبكة اختبار معزولة
make verify         # اختبار تكاملي للواجهة والصلاحيات والمخزون
make test-req6      # حاجز قاعدة الاختبار، القواعد، المقاييس ولوحات المراقبة
make demo-load      # 500 طلب k6 ومقارنة عدادات النسخ
make demo-security  # فحص القيم التجريبية في مخرجات Docker وLoki
```

اختبارات الاختفاء والتعافي المتعمدة هي `make demo-replica-failure` و`make demo-queue-alert` و`make demo-error-alert`. نفّذها بالتتابع على بيئة العرض المحلية. استخدم `make demo-trace` لتتبّع طلب واحد. تحفظ عمليات التحقق الجديدة مخرجاتها في `.demo-runtime/evidence/`، وتظل لقطات التحقق المرجعية تحت `docs/`.

لإعادة اختبار التجارة في متصفح Chromium:

```sh
npm ci --prefix tests/browser
(cd tests/browser && npx playwright install chromium)
npm test --prefix tests/browser
```

على Linux قد يحتاج Chromium مكتبات نظام إضافية. راجع [متطلبات Playwright](https://playwright.dev/docs/intro). على جهاز فيه Chrome بالفعل يمكنك تحديد مسار الملف التنفيذي عبر `COMMERCE_CHROME`. بعد تشغيل المشغّل يمكنك تنفيذ `node tests/browser/scenarios.mjs` لسيناريوهات المتطلب السادس و`node tests/browser/commerce-scenarios.mjs` لسيناريوهات التجارة.

## استكشاف المشكلات

| العَرَض | الإجراء |
|---|---|
| Docker غير متاح أو يوجد تعارض منافذ | افحص `docker info` و`docker compose ps -a`، ثم أوقف الخدمة التي تشغل المنفذ أو استعمل بيئة أخرى. |
| فشل الترحيل أو جاهزية المتجر | افحص `docker compose logs --tail 80 app-migrate replica-setup app db`. عند وجود وحدات تخزين قديمة استخدم ملف `.env` المطابق لها. |
| تعذّر تسجيل الدخول | نفّذ `make seed` وافحص الحساب وكلمة المرور في ملفك المحلي. عند رد `429` انتظر مدة `Retry-After`. |
| أزرار الاختبارات غير متاحة | شغّل `make web-demo-start` وافحص `.demo-runtime/runner.log` عند الحاجة. تحقق من تثبيت `k6` قبل تجارب الحمل. |
| انقطع اختبار أو بقيت خدمة متوقفة | انتظر انتهاء المشغّل، ثم نفّذ `make demo-reset` و`make health`. |
| تحتاج إيقاف العرض | نفّذ `make web-demo-stop` ثم `make stop`. يحتفظ الإيقاف بوحدات التخزين. |

صُمّم هذا الإعداد لعرض جامعي على العناوين المحلية. راجع [مراجعة اعتماديات Composer الموروثة](docs/BASELINE_SECURITY_REVIEW.md) و[دليل الأعطال](docs/requirement-6/TROUBLESHOOTING_AR.md). تُنسب المساهمات السابقة إلى أصحابها في [بيان المصدر والمساهمين](docs/ATTRIBUTION.md).
