import java.io.File
import org.apache.tools.ant.taskdefs.condition.Os
import org.gradle.api.DefaultTask
import org.gradle.api.GradleException
import org.gradle.api.logging.LogLevel
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.TaskAction

open class BuildTask : DefaultTask() {
    @Input
    var rootDirRel: String? = null
    @Input
    var target: String? = null
    @Input
    var release: Boolean? = null

    @TaskAction
    fun assemble() {
        // `tauri android build` compiles the Rust cdylib and symlinks it into
        // `src/main/jniLibs/<abi>/libmeridian_lib.so` before invoking Gradle.
        // Without this guard, Gradle's `rustBuild*` task re-invokes
        // `tauri android android-studio-script`, whose different Cargo env
        // fingerprint forces a second full release compile from `libc`.
        if (System.getenv("TAURI_SKIP_GRADLE_RUST_BUILD") == "1") {
            val targetName = target ?: throw GradleException("target cannot be null")
            val abi = when (targetName) {
                "aarch64" -> "arm64-v8a"
                "armv7" -> "armeabi-v7a"
                "i686" -> "x86"
                "x86_64" -> "x86_64"
                else -> throw GradleException("Unsupported target for TAURI_SKIP_GRADLE_RUST_BUILD: $targetName")
            }
            val prebuiltLib = File(project.projectDir, "src/main/jniLibs/$abi/libmeridian_lib.so")
            if (!prebuiltLib.isFile || prebuiltLib.length() <= 0L) {
                throw GradleException(
                    "TAURI_SKIP_GRADLE_RUST_BUILD=1 is set, but expected prebuilt library is missing or empty: ${prebuiltLib.absolutePath}"
                )
            }
            logger.lifecycle(
                "Skipping Gradle Rust build for target={} (TAURI_SKIP_GRADLE_RUST_BUILD=1; using prebuilt {})",
                targetName,
                prebuiltLib.absolutePath,
            )
            return
        }

        val executable = """pnpm""";
        try {
            runTauriCli(executable)
        } catch (e: Exception) {
            if (Os.isFamily(Os.FAMILY_WINDOWS)) {
                // Try different Windows-specific extensions
                val fallbacks = listOf(
                    "$executable.exe",
                    "$executable.cmd",
                    "$executable.bat",
                )
                
                var lastException: Exception = e
                for (fallback in fallbacks) {
                    try {
                        runTauriCli(fallback)
                        return
                    } catch (fallbackException: Exception) {
                        lastException = fallbackException
                    }
                }
                throw lastException
            } else {
                throw e;
            }
        }
    }

    fun runTauriCli(executable: String) {
        val rootDirRel = rootDirRel ?: throw GradleException("rootDirRel cannot be null")
        val target = target ?: throw GradleException("target cannot be null")
        val release = release ?: throw GradleException("release cannot be null")
        val args = listOf("tauri", "android", "android-studio-script");

        project.exec {
            workingDir(File(project.projectDir, rootDirRel))
            executable(executable)
            args(args)
            if (project.logger.isEnabled(LogLevel.DEBUG)) {
                args("-vv")
            } else if (project.logger.isEnabled(LogLevel.INFO)) {
                args("-v")
            }
            if (release) {
                args("--release")
            }
            args(listOf("--target", target))
        }.assertNormalExitValue()
    }
}