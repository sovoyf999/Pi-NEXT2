#include <jni.h>

#include <errno.h>
#include <fcntl.h>
#include <pty.h>
#include <signal.h>
#include <stdlib.h>
#include <sys/prctl.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>

static void free_array(char **a);

static char **to_array(JNIEnv *env, jobjectArray arr) {
    if (arr == NULL) return NULL;
    jsize n = (*env)->GetArrayLength(env, arr);
    char **out = (char **) calloc((size_t) n + 1, sizeof(char *));
    if (out == NULL) return NULL;
    for (jsize i = 0; i < n; i++) {
        jstring s = (jstring) (*env)->GetObjectArrayElement(env, arr, i);
        if (s == NULL) {
            out[i] = NULL;
        } else {
            const char *c = (*env)->GetStringUTFChars(env, s, NULL);
            if (c == NULL) {
                (*env)->DeleteLocalRef(env, s);
                free_array(out);
                return NULL;
            }
            out[i] = strdup(c);
            (*env)->ReleaseStringUTFChars(env, s, c);
            if (out[i] == NULL) {
                (*env)->DeleteLocalRef(env, s);
                free_array(out);
                return NULL;
            }
        }
        (*env)->DeleteLocalRef(env, s);
    }
    out[n] = NULL;
    return out;
}

static void free_array(char **a) {
    if (a == NULL) return;
    for (char **p = a; *p != NULL; p++) free(*p);
    free(a);
}

JNIEXPORT jint JNICALL
Java_dev_pidesktop_Pty_start(JNIEnv *env, jclass clazz, jstring cwd, jobjectArray argv,
                             jobjectArray envv, jint cols, jint rows, jintArray pidOut) {
    (void) clazz;

    const char *cwd_c = (*env)->GetStringUTFChars(env, cwd, NULL);
    if (cwd_c == NULL) return -1;

    char **argv_c = to_array(env, argv);
    char **env_c = to_array(env, envv);
    if (argv_c == NULL || env_c == NULL || argv_c[0] == NULL) {
        (*env)->ReleaseStringUTFChars(env, cwd, cwd_c);
        free_array(argv_c);
        free_array(env_c);
        return -1;
    }

    if (cols <= 0) cols = 80;
    if (rows <= 0) rows = 24;

    struct winsize ws;
    memset(&ws, 0, sizeof(ws));
    ws.ws_col = (unsigned short) cols;
    ws.ws_row = (unsigned short) rows;

    int master = -1;
    pid_t pid = forkpty(&master, NULL, NULL, &ws);
    if (pid < 0) {
        (*env)->ReleaseStringUTFChars(env, cwd, cwd_c);
        free_array(argv_c);
        free_array(env_c);
        return -1;
    }

    if (pid == 0) {
        // 子进程：只做 async-signal-safe 的事
        prctl(PR_SET_PDEATHSIG, SIGTERM);
        if (getppid() == 1) _exit(0);

        // The JVM may block/ignore signals for its threads; the shell must
        // start with a clean mask and default SIGPIPE so `cmd | head` works.
        sigset_t empty;
        sigemptyset(&empty);
        sigprocmask(SIG_SETMASK, &empty, NULL);
        struct sigaction dfl;
        memset(&dfl, 0, sizeof(dfl));
        dfl.sa_handler = SIG_DFL;
        sigemptyset(&dfl.sa_mask);
        sigaction(SIGPIPE, &dfl, NULL);

        chdir(cwd_c);
        execve(argv_c[0], argv_c, env_c);
        _exit(127);
    }

    (*env)->ReleaseStringUTFChars(env, cwd, cwd_c);
    free_array(argv_c);
    free_array(env_c);

    if (pidOut != NULL) {
        jint p = (jint) pid;
        (*env)->SetIntArrayRegion(env, pidOut, 0, 1, &p);
    }
    return master;
}

JNIEXPORT jint JNICALL
Java_dev_pidesktop_Pty_resize(JNIEnv *env, jclass clazz, jint fd, jint cols, jint rows) {
    (void) env;
    (void) clazz;
    if (cols <= 0) cols = 80;
    if (rows <= 0) rows = 24;
    struct winsize ws;
    memset(&ws, 0, sizeof(ws));
    ws.ws_col = (unsigned short) cols;
    ws.ws_row = (unsigned short) rows;
    return ioctl(fd, TIOCSWINSZ, &ws);
}

JNIEXPORT void JNICALL
Java_dev_pidesktop_Pty_winch(JNIEnv *env, jclass clazz, jint pid) {
    (void) env;
    (void) clazz;
    if (pid > 0) {
        kill(-(pid_t) pid, SIGWINCH);
    }
}

JNIEXPORT jint JNICALL
Java_dev_pidesktop_Pty_waitFor(JNIEnv *env, jclass clazz, jint pid) {
    (void) env;
    (void) clazz;
    int status = 0;
    pid_t r;
    do {
        r = waitpid((pid_t) pid, &status, 0);
    } while (r < 0 && errno == EINTR);

    if (r < 0) return -1;
    if (WIFEXITED(status)) return WEXITSTATUS(status);
    if (WIFSIGNALED(status)) return 128 + WTERMSIG(status);
    return status;
}