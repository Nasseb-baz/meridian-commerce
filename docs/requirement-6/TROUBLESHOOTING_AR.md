# استكشاف الأعطال

| المشكلة | التشخيص والاستعادة |
| --- | --- |
| خادم Prometheus يرفض البدء | نفّذ docker compose logs --tail 100 prometheus. افحص prometheus.yml وrules.yml بأمر make test-req6 عند توفر الحاوية. يمكن تشغيل promtool check config في صورة Prometheus نفسها عند فشل البدء. |
| هدف Laravel لونه أحمر | افتح /targets وحدد instance. استخدم make health ثم docker compose exec -T app curl -fsS http://app2/metrics بعد استعادة النسخة. تحقق من Redis وغياب إعادة تعيين خاطئة للمنافذ. |
| Grafana تظهر No data | افحص نطاق الزمن، وحدد آخر 10 أو 15 دقيقة، وشغّل make demo-load. افحص مصدر Prometheus. تصبح p95 والنسبة فارغتين عند غياب العينات الحديثة. تبقى up متاحة. |
| لم تظهر اللوحة تلقائيًا | تحقق من log الخاص بـgrafana ومن ملفات monitoring/grafana/provisioning. نفّذ python3 monitoring/grafana/build_dashboard.py بعد تعديل المصدر؛ انتظر مسح ملفات التجهيز أو أعد تشغيل grafana. |
| RabbitMQ Ready مرتفع | شغّل make health. راقب سجل العمال وMailpit والناشر. نفّذ make demo-reset إذا كانت العمال متوقفة من تجربة. صفر push consumers طبيعي في نظام polling. |
| التنبيه Pending فقط | يجب استمرار الشرط حتى انقضاء for. افحص Ready للرسائل، أو 5xx والحد الأدنى للمرور، أو up للنسخة. انتظر عددًا كافيًا من دورات الخمس ثواني. |
| التنبيه Firing دون بريد | افحص [Alertmanager](http://localhost:9093/) وdocker compose logs alertmanager. تحقق من Mailpit المحلي ومن subject المطابق؛ انتظر group_wait قبل أول رسالة. |
| Loki غير جاهز | قد يحتاج عدة ثوانٍ بعد الإقلاع. راجع /ready وdocker compose logs loki. افحص أن الحجم المحلي متاح وأن ملف التخزين قابل للقراءة. |
| لا توجد سجلات حديثة في Loki | افحص صفحة Alloy وعقدة loki.source.docker. تحقق من socket ومن اسم مشروع Compose ومن أن الحاوية تكتب JSON. يمكن إعادة تشغيل alloy مع الاحتفاظ بمجلد positions. |
| البحث لا يعرض رحلة طلب | استعمل UUID كاملًا ونطاق 15 دقيقة. تحقق أولًا من خرج make demo-trace ووجود outbox.event_created. إذا كانت أعمال Outbox متأخرة افحص publisher ثم queues والعمال. |
| مثال p95 برقم غير متوقع | تحقّق من مدة النافذة ووحداتها. سرعة k6 تشمل الشبكة وHAProxy، بينما يقيس Histogram معالجة Laravel. تُقدّر الشرائح من الحاويات. |
| ارتفاع الذاكرة أو امتلاء القرص | قارِن docker stats --no-stream وdocker system df بالنتائج النصية. احتفاظ Loki يومان وPrometheus يومان أو حد TSDB. راقب أيضًا ملفات Docker الدوّارة. يمكن إيقاف مكونات الرصد مؤقتًا مع استمرار التطبيق. |
| أوقفت خدمة وأُغلق الاختبار | نفّذ make demo-reset ثم make health. انتظر عودة الأهداف والقوائم إلى وضعها المعتاد. |
| فشل اختبار قاعدة البيانات | استخدم make test-req6. يحظر الحارس MySQL ويستخدم شبكة الاختبار الداخلية فقط. تفحّص اختبار inventory-test بدل توجيه الاختبار إلى قاعدة التطوير. |

تتعافى المقاييس عند وصول Redis مجددًا، ويكتب التطبيق حدث تحذير عند فقدان تسجيل القياس. يظل مسار order الأساسي قادرًا على رد نتيجة عمليته متى كانت تبعياته التجارية جاهزة.
