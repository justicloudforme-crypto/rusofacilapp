# ПРАВИЛА R8 ДЛЯ ОБОЛОЧКИ (долг 410, заход 7.331).
#
# Зачем. С февраля 2027 Google Play требует от сборок, у которых DEX-кода
# больше 10 МБ, сжатия, оптимизации и переименования (obfuscation,
# optimization, shrinking) не меньше 25 % каждого. У 1.0.17 DEX 37,3 МБ
# (4 файла), R8 был выключен, Play показывал «Obfuscation 2 %».
#
# Как читать этот файл. Каждое правило ниже узкое и объяснено. Общего
# «-keep class ** { *; }», «-dontobfuscate», «-dontshrink» или
# «-dontoptimize» здесь нет и быть не должно: любое из них молча обнуляет
# один из трёх процентов, и Play снова откажет. Это стережёт
# `npm run check:android-r8` — и в этом файле, и в правилах, которые
# приносят сами библиотеки (сборка печатает их в
# app/build/outputs/mapping/release/configuration.txt).
#
# Что уже сделано без нас и потому здесь НЕ повторено:
# * getDefaultProguardFile('proguard-android-optimize.txt') (build.gradle)
#   держит методы с @JavascriptInterface — на них стоит мост
#   «androidBridge» (com.getcapacitor.MessageHandler) и служебные
#   плагины ядра (CapacitorHttp, CapacitorCookies, SystemBars), — а также
#   Parcelable, enum, нативные методы и классы из манифеста.
# * Классы из AndroidManifest.xml (MainActivity, службы media-session,
#   приёмники local-notifications, провайдеры) держит AAPT сам.
# * RevenueCat (purchases, purchases-hybrid-common, …-ui), Play Billing,
#   androidx.credentials и Google Identity приносят свои consumer-правила
#   внутри AAR — они попадают в R8 автоматически.

# --- 1. Читаемые стеки падений ---------------------------------------------
# Номера строк остаются в DEX, имя файла заменяется словом «SourceFile».
# Вместе с mapping.txt (он уезжает в AAB и в Play сам) Play Console и
# Android vitals показывают падение настоящими именами классов и строками.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# --- 2. Мост Capacitor: аннотации, по которым он находит плагины -----------
# Capacitor во время работы читает аннотации классов и методов:
# @CapacitorPlugin(name = …, permissions = …) у класса плагина и
# @PluginMethod / @PermissionCallback / @ActivityCallback у методов
# (com.getcapacitor.PluginHandle, Plugin.getPermissionStates). R8 в полном
# режиме без этого атрибута выбросил бы аннотации, и мост не нашёл бы ни
# одного метода — на сайте это «plugin is not implemented».
-keepattributes RuntimeVisibleAnnotations,RuntimeVisibleParameterAnnotations,AnnotationDefault

# Сами типы аннотаций моста. Значения name() и permissions() читаются
# через методы аннотации; если R8 сочтёт их неиспользуемыми (вызовы идут
# изнутри библиотеки через рефлексию), значение по умолчанию пропадёт.
# Правило держит только эти шесть крошечных интерфейсов, не пакет целиком.
-keep @interface com.getcapacitor.annotation.CapacitorPlugin { *; }
-keep @interface com.getcapacitor.annotation.Permission { *; }
-keep @interface com.getcapacitor.annotation.PermissionCallback { *; }
-keep @interface com.getcapacitor.annotation.ActivityCallback { *; }
-keep @interface com.getcapacitor.PluginMethod { *; }
-keep @interface com.getcapacitor.NativePlugin { *; }

# Классы плагинов (наших и сторонних) держит consumer-правило самого
# Capacitor (node_modules/@capacitor/android/capacitor/proguard-rules.pro):
#   -keep public class * extends com.getcapacitor.Plugin { *; }
# Это узкое правило: только классы-плагины, а не их помощники.

# --- 3. Наши собственные плагины -------------------------------------------
# RfSharePlugin, RfReviewPlugin, RfGoogleSignInPlugin регистрируются в
# MainActivity.registerPlugin(…), и сайт зовёт их по имени из аннотации
# (RfShare, RfReview, RfGoogleSignIn). Правило Capacitor выше их уже
# держит; здесь оно продублировано явно и узко, чтобы смена правил
# библиотеки при переходе на Capacitor 9 не уронила наш мост молча.
# Держим только конструктор и методы, которые видит сайт.
-keep class com.rusofacilapp.app.Rf*Plugin {
    public <init>();
    @com.getcapacitor.PluginMethod public <methods>;
}

# --- 4. RevenueCat и Play Billing -------------------------------------------
# Правила приходят из AAR RevenueCat и com.android.billingclient (их
# consumer-proguard). Своих правил не добавляем: RevenueCat прямо пишет,
# что дополнительная настройка R8 не нужна. Проверка — инициализация
# Purchases и запрос предложений на эмуляторе сжатой сборкой (7.331).

# --- 5. local-notifications и media-session ---------------------------------
# Приёмники напоминаний и служба проигрывателя объявлены в манифесте —
# их держит AAPT. Напоминания хранятся как JSON (org.json, система), а не
# через рефлексию; звук ищется по имени ресурса (getIdentifier), а это
# касается ресурсов, не кода — поэтому сжатие ресурсов (shrinkResources)
# в 7.331 не включено вовсе. Своих правил не нужно; проверка — пробное
# напоминание и звук рассказа в шторке на эмуляторе сжатой сборкой.

# --- 6. Остальные плагины (app, haptics, preferences, splash-screen,
# status-bar) — только классы-плагины, их держит правило Capacitor.
# Заставка ищет макет и картинку по имени ресурса — опять ресурсы, не код.
