import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
}

android {
    namespace = "dev.pidesktop"
    // compileSdk 只决定「能用哪些 API 编译」，与 targetSdk（运行时行为）无关。
    // Compose BOM 2026.12 起要求编译目标 ≥ 37.1，所以这里用 37 + minor 2 = 37.2；
    // targetSdk 仍是 28，原因见 lint 块里的注释（exec 权限）。
    compileSdk = 37
    compileSdkMinor = 2

    defaultConfig {
        applicationId = "dev.tau"
        minSdk = 26
        targetSdk = 28
        // 0.1β 是改名 Pi-NEXT、0.3β 是改名 Tau 后的版本序列（见 ssot/manifest.json 的
        // app.versionSeries）。versionCode 仍然单调递增，保证能覆盖安装旧版。
        versionCode = 113
        versionName = "0.3β"
    }

    // The keystore is never committed. Generate one locally:
    //   keytool -genkeypair -keystore keystore/debug.keystore -alias androiddebugkey \
    //     -storepass android -keypass android -keyalg RSA -keysize 2048 -validity 10000
    // Without it the build stays unsigned instead of failing: `validateSigningRelease`
    // aborts the task when a build type points at a signing config with no store file,
    // which is exactly the case in CI (the keystore is gitignored).
    val hasKeystore = file("keystore/debug.keystore").exists()

    signingConfigs {
        if (hasKeystore) {
            create("pi") {
                storeFile = file("keystore/debug.keystore")
                storePassword = "android"
                keyAlias = "androiddebugkey"
                keyPassword = "android"
            }
        }
    }

    buildTypes {
        getByName("debug") {
            if (hasKeystore) signingConfig = signingConfigs.getByName("pi")
        }
        getByName("release") {
            isMinifyEnabled = false
            if (hasKeystore) signingConfig = signingConfigs.getByName("pi")
        }
    }

    lint {
        // targetSdk 28 is deliberate: Android 10+ denies exec() from app-private
        // storage, which the bundled Node/Pi runtime depends on.
        disable += "ExpiredTargetSdkVersion"
    }

    buildFeatures { compose = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    androidResources {
        // 运行时包已经是 xz/deflate 压过的，APK 再压一遍既慢又压不动多少
        noCompress += listOf("zip", "xz")
    }
    packaging {
        jniLibs.useLegacyPackaging = true
        resources.excludes += setOf("META-INF/*.kotlin_module")
    }
}

// app.js 是 tools/ts-app/app.ts 的类型擦除产物。打包前重跑构建，
// 保证 APK 里永远是最新源码；没有 node 的环境（纯 Gradle CI）跳过，
// 用仓库里已提交的产物 —— verify-app-ts 门禁负责核对两者一致。
val buildAppJs by tasks.registering(Exec::class) {
    val rootDir = rootProject.projectDir
    onlyIf { file("$rootDir/tools/ts-app/app.ts").exists() }
    workingDir = rootDir
    commandLine("sh", "-c",
        "command -v node >/dev/null 2>&1 && node tools/build-app.mjs || echo 'node not found; using committed app.js'")
}
tasks.named("preBuild") { dependsOn(buildAppJs) }

kotlin {
    compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
}

dependencies {
    implementation(libs.shizukuApi)
    implementation(libs.xz)
    implementation(libs.shizukuProvider)
    implementation(libs.backdrop)
    implementation(libs.shapes)
    implementation(platform(libs.compose.bom))
    implementation(libs.activity.compose)
    implementation(libs.compose.ui)
    implementation(libs.compose.ui.graphics)
    implementation(libs.compose.foundation)
    implementation(libs.compose.material3)
}
