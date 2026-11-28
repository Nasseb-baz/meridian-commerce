# جولة في الكود

## HTTP والمقاييس

| الملف | ماذا يحدث عند التنفيذ؟ |
| --- | --- |
| [bootstrap/app.php](../../bootstrap/app.php) | يسجل ObserveHttp مبكرًا، وينشر مسار المقاييس خارج مجموعة جلسة الويب، ويعيد رأس الارتباط من معالج الاستثناءات. بدونه يمكن أن يغيب المعرّف في بعض استجابات الخطأ. |
| [ObserveHttp.php](../../app/Http/Middleware/ObserveHttp.php) | تتحقق handle من الرأس وتبدأ ساعة monotonic. تقرأ terminate القالب والحالة النهائية وتسجل القياس وتمسح السياق. تُرجع method طرق HTTP من مجموعة محدودة. |
| [HttpMetrics.php](../../app/Support/Observability/HttpMetrics.php) | يختار record حاوية قياس واحدة ويزيد الحقول باستخدام Lua. تستخرج exposition عدادات Redis وتحول الحاويات إلى سلسلة تراكمية صالحة للسحب. يضمن Redis تراكم الحالة خارج عملية PHP. |
| [MetricsController.php](../../app/Http/Controllers/MetricsController.php) | ينشر النص الخام، ويُظهر فشل قراءة المقاييس كاستجابة 503. يمنع الطلبات الموسومة بأنها مرّت عبر HAProxy. |
| [config/database.php](../../config/database.php)، [config/observability.php](../../config/observability.php)، و[HAProxy](../../docker/haproxy/haproxy.cfg) | تحدد إعدادات Redis وخيار القياس وهوية مصدر السجلات، وتحجب نقطة السحب على المنفذ العام. يستخدم IdentifyInstance تعريف النسخة الموجود في Phase 1. |

أسماء المسارات تأتي من Laravel Router.

~~~text
commerce_http_requests_total{method="GET",route="api/v1/products",status="200"} …
commerce_http_request_duration_seconds_bucket{le="0.025"} …
~~~

## أحداث الطلب ومرور المعرّف

| الملف | آلية العمل |
| --- | --- |
| [Correlation.php](../../app/Support/Observability/Correlation.php) | valid تقيّد شكل UUID وطوله. set تهيّئ الحالة أو تمسحها. order تضيف رقم الطلب بعد تخصيصه، وfields تنتج الحقول التي يمكن إضافتها إلى السجل والحمولة. |
| [InventoryGrpc.php](../../app/Modules/Orders/Services/InventoryGrpc.php) | quantity تجمع مسار استدعاءات المخزون، وتضع المعرّف في metadata وتسجل الإجراء والنتيجة والمدة. غيابها هنا يقطع السلسلة عند حدود Laravel. |
| [observability.py](../../inventory-service/observability.py)، [server.py](../../inventory-service/server.py) و[Dockerfile](../../inventory-service/Dockerfile) | يلفّ intercept_service كل RPC أحادي ويسجل النتيجة في finally حتى عند الرفض. يحتاج الخادم إلى تسجيل المعترض ونسخه إلى الصورة. يستثنى الاستدعاء الدوري للفحص. |
| [OrderService.php](../../app/Modules/Orders/Services/OrderService.php) | يسجل بدء الإنشاء ومعرف المستخدم، ثم يربط رقم الطلب في نفس سياق التخزين، ويسجّل order.persisted بعد اكتمال المعاملة. تبقى عمليات حجز المخزون والتعويض في مسارها الأصلي. |
| [PublishOrderEvents.php](../../app/Jobs/PublishOrderEvents.php) | stage يحفظ صف المهمة ضمن معاملة الطلب. handle يسجل استلام الناشر ويطلق الإشعار والبث والبريد. ينقل السياق القادم من MySQL إلى الحمولة التالية. |
| [QueueObservation.php](../../app/Support/Observability/QueueObservation.php) | تضيف register حقول الحمولة. يستعيد JobProcessing الحقول، وتسجل الأحداث الإنهاء وإعادة الجدولة والفشل. ينظف JobAttempted السياق حتى إذا رمى العامل استثناء. |
| [ConfirmingRabbitMQQueue.php](../../app/Support/Queue/ConfirmingRabbitMQQueue.php) | يسجل publishBasic النشر بعد confirmation حقيقي من الوسيط. تبقى خصائص الرسائل الأصلية وآلية الإقرار. |
| [CreateNotificationJob.php](../../app/Jobs/CreateNotificationJob.php) و[SendOrderConfirmationEmail.php](../../app/Modules/Orders/Listeners/SendOrderConfirmationEmail.php) | يبدأ التسجيل بعد الإدراج الحقيقي أو تأكيد SMTP وتسجيل توقيت الإرسال. تظل آليات منع التكرار واسترجاع العمل فعالة. |

~~~php
$metadata = $id === null ? [] : ['x-correlation-id' => [$id]];
~~~

## التسجيل والحماية

يربط AppServiceProvider كائن Correlation بالنطاق الحالي ويسجل QueueObservation. تمر EventLog::write عبر Monolog، ويحدد config/logging.php قناة commerce. تبني SafeJsonFormatter::format كائنًا جديدًا وتضع وقت UTC ونصًا ثابتًا. تختصر SafeFailedJobs::log الاستثناء إلى نوعه وتترك بيانات المحاولة لأمر queue:retry. يسجل AuthController نتيجة تسجيل الدخول دون إدراج مدخلاته. إلغاء هذه الطبقة قد يعيد رسائل الاستثناءات والسياقات الخام إلى السجلات.

## البنية والأتمتة

- يضيف docker-compose.yml الخدمات الخمس بإصدارات ثابتة ومنافذ loopback وتخزين دائم. يعطي العمال والناشر أسماء خدمة ونسخة مستقلة.
- يحدد monitoring/prometheus/prometheus.yml السحب، ويحدد rules.yml المقاييس المسجلة والتنبيهات، ويغطي rules.test.yml العتبات والمرور القليل والحالة العادية والتعافي باستخدام أزمنة اختبارية ثابتة.
- يحدد monitoring/alertmanager/alertmanager.yml تجميع الإشعارات حسب اسم التنبيه والنسخة أو القائمة، ويرسل SMTP إلى Mailpit.
- يحدد monitoring/loki/loki.yml تخزين TSDB وفترة الاحتفاظ. يجد monitoring/alloy/config.alloy حاويات المشروع ويحفظ الحقول المرجعية داخل JSON.
- يعرّف monitoring/grafana/build_dashboard.py الأقسام والاستعلامات وينتج ملف JSON. تربط مجلدات provisioning المصادر واللوحة عند إعادة التشغيل.
- يختبر scripts/test-req6.sh الحارس أولًا ثم PHPUnit وPromtool وAlertmanager ونقاط الخدمة. يختبر ObservabilityTest.php UUID والرأس في استثناء HTTP والمنسق وتنظيف العامل.
- ينفذ scripts/requirement6.py أدوات العرض ويجمع أدلة من واجهات الخدمة. يحمي وظائف توقف الخدمات باستخدام أدوات phase1.py وكتل finally. يربط Makefile بين أسماء المقابلة وبين هذه الوظائف.
